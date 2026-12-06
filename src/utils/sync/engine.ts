import { WebdavError, assertOk, authHeader, normalizeTarget } from '../webdav'
import { planMerge } from './merge'
import {
  SnapshotFormatError,
  countsOf,
  emptySnapshot,
  hashesOf,
  parseSnapshot,
  sameHashes,
  serializeSnapshot,
  toCanonical
} from './snapshot'
import type {
  SyncOptions,
  SyncPlan,
  SyncPort,
  SyncProgress,
  SyncResult,
  SyncSnapshot,
  WebdavResponse,
  WebdavTransport
} from './types'

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'

interface PulledRemote {
  snapshot: SyncSnapshot
  exists: boolean
  etag: string | null
}

function report(progress: SyncOptions['onProgress'], phase: SyncProgress['phase'], message: string, percent: number): void {
  progress?.({ phase, message, percent })
}

/**
 * 同步主流程：
 *   校验地址 → 探测目录/认证 → 读本地 → 拉远端 → 三方合并 → 写回本地 → 上传合并结果 → 落基线
 *
 * 任何一步失败都抛出带类别的 WebdavError，本地库只有在「合并完成」之后才会被写入，
 * 拉取失败不会动到现有数据。
 */
export async function runSync(port: SyncPort, transport: WebdavTransport, options: SyncOptions): Promise<SyncResult> {
  const startedAt = Date.now()
  const target = normalizeTarget(options.url, options.remotePath)
  const timeoutMs = options.timeoutMs ?? 30_000
  const commonHeaders: Record<string, string> = { Authorization: authHeader(options.username, options.password) }

  // 1) 目录与认证：PROPFIND Depth:0。部分服务器不支持 PROPFIND，此时不阻断，交给后续 GET/PUT 判定。
  report(options.onProgress, 'checking', '正在检查远端目录与账号权限…', 5)
  const probe = await transport.request({
    method: 'PROPFIND',
    url: target.baseUrl,
    headers: { ...commonHeaders, Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
    timeoutMs
  })
  if (probe.status === 401 || probe.status === 403 || probe.status === 404) {
    assertOk(probe, '检查远端目录')
  } else if (probe.status === 405 || probe.status === 501) {
    report(options.onProgress, 'checking', '服务器不支持目录探测，改为直接读写文件…', 8)
  } else if (probe.status >= 500) {
    throw new WebdavError('server', `服务器暂时不可用（HTTP ${probe.status}）`, probe.status)
  }

  // 2) 本地数据（实现方在这里补 uid）
  report(options.onProgress, 'reading', '正在读取本地题库…', 15)
  const localData = await port.read()
  const localSnapshot = toCanonical(localData, options.deviceId)

  const pullOnce = async (): Promise<PulledRemote> => {
    report(options.onProgress, 'pulling', '正在拉取远端快照…', 30)
    let response: WebdavResponse
    try {
      response = await transport.request({
        method: 'GET',
        url: target.fileUrl,
        headers: commonHeaders,
        timeoutMs
      })
    } catch (error) {
      if (error instanceof WebdavError && error.kind === 'timeout') {
        throw new WebdavError(
          'timeout',
          `拉取超时（${Math.round(timeoutMs / 1000)} 秒）：题库较大或服务器响应慢，可把设置里的「请求超时」调到 120 秒再试`
        )
      }
      throw error
    }
    if (response.status === 404) {
      return { snapshot: emptySnapshot(options.deviceId), exists: false, etag: null }
    }
    // 207 也是 2xx：GET 落到目录上时服务器会回目录列表（XML），
    // 若直接交给 JSON.parse 只会得到「不是合法 JSON」，掩盖了真正原因。
    if (response.status === 207) {
      throw new WebdavError(
        'format',
        '远端路径指向的是目录而不是文件：请检查「快照文件名」是否漏写，或目录是否已写进服务器地址',
        207
      )
    }
    assertOk(response, '拉取远端快照')
    const contentType = (response.headers['content-type'] ?? '').toLowerCase()
    if (contentType.includes('text/html') || contentType.includes('application/xml')) {
      throw new WebdavError(
        'format',
        `远端返回的是网页或目录列表（Content-Type: ${contentType}），不是同步快照：地址可能指到了网盘首页/分享页，或快照文件名写错`
      )
    }
    const etag = response.headers.etag ?? response.headers['x-etag'] ?? null
    let snapshot
    try {
      snapshot = parseSnapshot(response.body)
    } catch (error) {
      // 归到 format 类，界面才会给出「覆盖云端重建」这种对症提示
      if (error instanceof SnapshotFormatError) throw new WebdavError('format', error.message)
      throw error
    }
    return { snapshot, exists: true, etag }
  }

  let attempt = 0
  let pulled = await pullOnce()
  let plan: SyncPlan
  let pushed: WebdavResponse
  /** 本次是否真的上传了：远端已经是同一份数据时跳过 PUT */
  let uploaded = false

  for (;;) {
    report(options.onProgress, 'merging', options.overwriteRemote ? '正在整理要上传的数据…' : '正在比对两端差异…', 45)
    plan = planMerge(pulled.snapshot, localSnapshot, await port.readBaseline(), {
      overwriteRemote: options.overwriteRemote
    })

    if (!options.overwriteRemote) {
      report(options.onProgress, 'applying', '正在写回本地题库…', 62)
      await port.apply(plan)
    }

    // 合并结果与远端逐行哈希一致 → 远端已经是最新，不必再全量上传
    // （题库含图片，一次 PUT 几十 MB；跳过能直接消灭「上传阶段超时」的大半场景）
    const unchanged =
      !options.overwriteRemote && pulled.exists && sameHashes(hashesOf(plan.merged), hashesOf(pulled.snapshot))

    if (unchanged) {
      report(options.onProgress, 'pushing', '云端已是最新，跳过上传', 90)
      break
    }

    report(options.onProgress, 'pushing', '正在上传合并结果…', 80)
    const body = serializeSnapshot(plan.merged)
    try {
      pushed = await transport.request({
        method: 'PUT',
        url: target.fileUrl,
        headers: {
          ...commonHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          ...(pulled.etag
            ? { 'If-Match': pulled.etag }
            : pulled.exists
              ? {}
              : { 'If-None-Match': '*' })
        },
        body,
        timeoutMs
      })
    } catch (error) {
      if (error instanceof WebdavError && error.kind === 'timeout') {
        throw new WebdavError(
          'timeout',
          `上传超时（${Math.round(timeoutMs / 1000)} 秒）：云端可能留下不完整文件。` +
            '先重试一次；若提示「远端快照内容不完整 / 不是合法 JSON」，用「用本地覆盖云端」重建，' +
            '或把设置里的「请求超时」调到 120 秒'
        )
      }
      throw error
    }

    if (pushed.status === 412 && attempt === 0) {
      // 另一台设备在这几秒内改动了远端：重新拉一次再合并，最多重试一次
      attempt += 1
      report(options.onProgress, 'pulling', '远端刚被其他设备改动，正在重新合并…', 70)
      pulled = await pullOnce()
      continue
    }
    assertOk(pushed, '上传同步结果')
    uploaded = true
    break
  }

  const hashes = hashesOf(plan.merged)
  await port.writeBaseline({
    version: 1,
    deviceId: options.deviceId,
    syncedAt: new Date().toISOString(),
    hashes
  })

  plan.merged.counts = countsOf(plan.merged)
  report(options.onProgress, 'done', '同步完成', 100)
  return {
    report: plan.report,
    snapshot: plan.merged,
    pushedBytes: uploaded ? serializeSnapshot(plan.merged).length : 0,
    pulledBytes: pulled.exists ? JSON.stringify(pulled.snapshot).length : 0,
    firstSync: !pulled.exists,
    uploaded,
    durationMs: Date.now() - startedAt
  }
}

/** 连通性 + 认证测试：只做 PROPFIND，不读不写任何文件 */
export async function testWebdav(
  transport: WebdavTransport,
  options: { url: string; username: string; password: string; timeoutMs?: number }
): Promise<{ status: number }> {
  const target = normalizeTarget(options.url, 'probe.json')
  const response = await transport.request({
    method: 'PROPFIND',
    url: target.baseUrl,
    headers: {
      Authorization: authHeader(options.username, options.password),
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8'
    },
    body: PROPFIND_BODY,
    timeoutMs: options.timeoutMs ?? 20_000
  })
  if (response.status === 405 || response.status === 501) {
    throw new WebdavError('unsupported', '目录能连上，但服务器不支持 WebDAV 目录探测', response.status)
  }
  assertOk(response, '测试连接')
  return { status: response.status }
}
