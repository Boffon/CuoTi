/**
 * 同步功能的可复现验证脚本（不依赖真实网盘）。
 *
 *   node scripts/fake-webdav.mjs 5178 &
 *   npm run check:sync
 *
 * 覆盖：地址校验 → 快照规范 → 三方合并判定表 → 真实 HTTP 往返（含 401/404/423/412/超时/首次同步/覆盖云端）
 *      → 题图资源分离（v2 快照：图片单独上传/下载/清理）与旧版 v1 快照迁移
 */
import {
  WebdavError,
  checkRemotePath,
  checkWebdavUrl,
  DEFAULT_SYNC_TIMEOUT_MS,
  describeWebdavError,
  normalizeSyncTimeout
} from '../src/utils/webdav'
import { createSyncPort } from '../src/utils/sync/port'
import { planMerge } from '../src/utils/sync/merge'
import { hashesOf, parseSnapshot, sameHashes, serializeSnapshot, toCanonical } from '../src/utils/sync/snapshot'
import { runSync, testWebdav } from '../src/utils/sync/engine'
import { assetPathOf } from '../src/utils/sync/assets'
import type { SyncBaseline, SyncLocalData, SyncSnapshot, SyncStore, WebdavTransport } from '../src/utils/sync/types'

const BASE = process.env.WEBDAV_BASE_URL || 'http://127.0.0.1:5178'

let passed = 0
let failed = 0

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
  } else {
    failed += 1
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function section(title: string): void {
  console.log(`\n${title}`)
}

// ---------------------------------------------------------------- 纯函数

section('一、地址校验')
{
  const bare = checkWebdavUrl('dav.example.com/dav/cuoti')
  check('未写协议默认 https', bare.ok && bare.normalized === 'https://dav.example.com/dav/cuoti')
  const slash = checkWebdavUrl('https://dav.example.com/dav/cuoti///')
  check('去掉末尾斜杠', slash.ok && slash.normalized === 'https://dav.example.com/dav/cuoti')
  check('拒绝空格', !checkWebdavUrl('https://dav example.com/dav').ok)
  check('拒绝 query', !checkWebdavUrl('https://dav.example.com/dav?x=1').ok)
  check('拒绝内嵌账号', !checkWebdavUrl('https://user:pass@dav.example.com/dav').ok)
  check('拒绝非 http 协议', !checkWebdavUrl('ftp://dav.example.com/dav').ok)
  check('留空报错', !checkWebdavUrl('   ').ok)
  const http = checkWebdavUrl('http://192.168.1.10:5005/dav')
  check('明文 http 给出警告但可用', http.ok && !!http.warning)
  check('文件名默认可用', checkRemotePath('cuoti-sync.json').ok)
  check('文件名拒绝 ..', !checkRemotePath('../cuoti.json').ok)
  check('文件名拒绝开头斜杠', !checkRemotePath('/cuoti.json').ok)
}

section('二、快照规范与哈希')
{
  const data = localData()
  const snap = toCanonical(data, 'dev-a')
  check('快照不带本地自增 id', !('id' in (snap.students[0] as Record<string, unknown>)))
  check('外键转成 uid', (snap.papers[0] as Record<string, unknown>).studentUid === 's-1')
  const parsed = parseSnapshot(serializeSnapshot(snap))
  check('序列化后可原样解析', JSON.stringify(hashesOf(parsed)) === JSON.stringify(hashesOf(snap)))
  check('两次计算哈希稳定', hashesOf(parsed).students['s-1'] === hashesOf(snap).students['s-1'])

  let formatError = false
  try {
    parseSnapshot('{"format":"other"}')
  } catch {
    formatError = true
  }
  check('拒绝非本应用的快照', formatError)

  const dirty = JSON.parse(serializeSnapshot(snap)) as Record<string, any>
  dirty.questions.push({ text: '没有 uid 的行' })
  check('丢弃缺 uid 的行而不是报错', parseSnapshot(dirty).questions.length === snap.questions.length)

  // v2：快照不再内联图片，只带资源引用
  const snapText = serializeSnapshot(snap)
  check('快照版本为 2', snap.version === 2)
  check('快照题目不再内联图片 dataURL', !('image' in snap.questions[0]) && !('answerImage' in snap.questions[0]))
  check('快照题目保留图片引用', snap.questions[0].imageRef === 'qimg:q:test-1')
  check('整份快照不含 data:image 内联串', !snapText.includes('data:image'))

  // 向后兼容：仍能读取旧版 v1（图片内联在题目行里）
  const legacy = JSON.parse(snapText) as Record<string, any>
  legacy.version = 1
  legacy.questions[0].image = TEST_IMAGE
  delete legacy.questions[0].imageRef
  let legacyOk = true
  try {
    const parsedLegacy = parseSnapshot(legacy)
    legacyOk = parsedLegacy.questions.length === 1 && parsedLegacy.questions[0].image === TEST_IMAGE
  } catch {
    legacyOk = false
  }
  check('仍能解析旧版 v1 快照（图片内联）', legacyOk)
  let v3Rejected = false
  try {
    parseSnapshot({ ...JSON.parse(snapText), version: 3 })
  } catch (error) {
    v3Rejected = /升级应用/.test((error as Error).message)
  }
  check('更高版本的快照提示升级应用', v3Rejected)
}

section('二之二、超时配置与坏快照分类')
{
  check('超时默认 60 秒', normalizeSyncTimeout(undefined) === DEFAULT_SYNC_TIMEOUT_MS && DEFAULT_SYNC_TIMEOUT_MS === 60_000)
  check('超时接受 120 秒', normalizeSyncTimeout(120_000) === 120_000)
  check('超时下限 10 秒', normalizeSyncTimeout(1_000) === 10_000 && normalizeSyncTimeout(0) === 60_000)
  check('超时上限 300 秒', normalizeSyncTimeout(9_999_999) === 300_000)
  check('超时脏数据回落默认', normalizeSyncTimeout('abc' as unknown as number) === 60_000)

  const errorOf = (input: string): string => {
    try {
      parseSnapshot(input)
      return ''
    } catch (error) {
      return (error as Error).message
    }
  }
  check('空文件 → 指出上传中断', /空文件/.test(errorOf('   ')))
  check('网页 → 指出地址/文件名问题', /网页或目录列表/.test(errorOf('<!doctype html><html></html>')))
  check('半截 JSON → 指出内容不完整', /内容不完整/.test(errorOf('{"format":"cuoti-sync","students":[{"uid":"a"')))
  check('乱码 → 指出不是合法 JSON', /不是合法的 JSON/.test(errorOf('PK\u0003\u0004binary')))
  check('带 BOM 的快照可正常解析', parseSnapshot('\uFEFF' + serializeSnapshot(toCanonical(localData(), 'dev-a'))).students.length === 2)

  const left = hashesOf(toCanonical(localData(), 'dev-a'))
  const right = hashesOf(toCanonical(localData(), 'dev-b'))
  check('同数据的哈希判定一致（忽略设备与时间）', sameHashes(left, right))
  const changed = JSON.parse(JSON.stringify(left)) as typeof left
  changed.students['s-1'] = 'x'
  check('任一行变化即判定不一致', !sameHashes(left, changed))
}

section('三、三方合并判定')
{
  const base = (snap: SyncSnapshot): SyncBaseline => ({ version: 1, hashes: hashesOf(snap) })

  // 首次同步：基线为空，本地有数据、远端空 → 不动本地，等待上传
  const first = planMerge(empty(), toCanonical(localData(), 'dev-a'), null)
  check('首次同步不产生本地写入', first.mutations.upserts.length === 0 && first.mutations.deletes.length === 0)
  check('首次同步保留本地全部行', first.merged.students.length === 2 && first.merged.questions.length === 1)

  const local = toCanonical(localData(), 'dev-a')
  const baseline = base(local)

  // 远端新增
  {
    const remote = clone(local)
    remote.students.push({ uid: 's-3', name: '新同学', grade: '高二', subjects: [], archived: false, created_at: '2026-03-01' })
    const plan = planMerge(remote, local, baseline)
    check('远端新增 → 写入本地', plan.report.added.students === 1 && plan.merged.students.length === 3)
    check('新增行进入 upsert', plan.mutations.upserts.some((item) => item.store === 'students' && item.row.uid === 's-3'))
  }

  // 远端修改
  {
    const remote = clone(local)
    remote.students[0].name = '远端改名'
    const plan = planMerge(remote, local, baseline)
    check('仅远端修改 → 采用远端', plan.report.updated.students === 1 && plan.merged.students[0].name === '远端改名')
  }

  // 两端都改
  {
    const local2 = clone(local)
    local2.students[0].name = '本地改名'
    const remote = clone(local)
    remote.students[0].name = '远端改名'
    const plan = planMerge(remote, local2, baseline)
    check('两端都改 → 冲突且保留本地', plan.report.conflicts.length === 1 && plan.merged.students[0].name === '本地改名')
    check('冲突记录标明保留本地', plan.report.conflicts[0].resolution === 'local-wins')
  }

  // 远端删除 + 本地未动
  {
    const remote = clone(local)
    remote.students = remote.students.filter((row) => row.uid !== 's-2')
    const plan = planMerge(remote, local, baseline)
    check('远端删除 → 本地跟随删除', plan.report.deleted.students === 1)
    check('删除进入 mutations.deletes', plan.mutations.deletes.some((item) => item.uid === 's-2'))
    check('合并结果不含已删行', plan.merged.students.every((row) => row.uid !== 's-2'))
  }

  // 远端删除 + 本地改过
  {
    const local2 = clone(local)
    local2.students[1].name = '本地改过'
    const remote = clone(local)
    remote.students = remote.students.filter((row) => row.uid !== 's-2')
    const plan = planMerge(remote, local2, baseline)
    check('远端删但本地改过 → 保本地', plan.report.deleted.students === 0 && plan.merged.students.length === 2)
    check('记为冲突', plan.report.conflicts.some((item) => item.uid === 's-2' && item.resolution === 'local-wins'))
  }

  // 本地删除 + 远端未动
  {
    const local2 = clone(local)
    local2.students = local2.students.filter((row) => row.uid !== 's-2')
    const plan = planMerge(local, local2, baseline)
    check('本地删除不复活', plan.merged.students.every((row) => row.uid !== 's-2'))
    check('本地删除不产生远端操作', plan.mutations.upserts.length === 0)
  }

  // 本地删除 + 远端改过
  {
    const local2 = clone(local)
    local2.students = local2.students.filter((row) => row.uid !== 's-2')
    const remote = clone(local)
    remote.students[1].name = '远端改过'
    const plan = planMerge(remote, local2, baseline)
    check('本地删但远端改过 → 恢复远端', plan.merged.students.length === 2)
    check('恢复记为 remote-wins', plan.report.conflicts.some((item) => item.uid === 's-2' && item.resolution === 'remote-wins'))
  }

  // 悬空引用
  {
    const remote = clone(local)
    remote.papers = []
    remote.questions[0].paperUid = 'ghost-paper'
    const plan = planMerge(remote, local, baseline)
    check('缺失的试卷引用被置空', plan.merged.questions[0].paperUid === null)
    check('统计悬空引用数量', plan.report.orphanRefs >= 1)
  }
}

// ---------------------------------------------------------------- 端口与网络

const TEST_IMAGE = 'data:image/png;base64,AAAA'

function localData(): SyncLocalData {
  return {
    students: [
      { id: 1, uid: 's-1', name: '小林', grade: '高三', subjects: ['数学'], archived: false, created_at: '2026-02-01T00:00:00.000Z' },
      { id: 2, uid: 's-2', name: '小周', grade: '高二', subjects: ['物理'], archived: false, created_at: '2026-02-02T00:00:00.000Z' }
    ],
    papers: [
      {
        id: 10,
        uid: 'p-1',
        student_id: 1,
        student_name: '小林',
        title: '三月月考',
        kind: 'monthly',
        subject: '数学',
        grade: '高三',
        exam_date: '2026-03-10',
        page_count: 4,
        created_at: '2026-03-10T00:00:00.000Z'
      }
    ],
    questions: [
      {
        id: 100,
        uid: 'q-1',
        paper_id: 10,
        student_id: 1,
        source: {
          paper_id: 10,
          paper_title: '三月月考',
          subject: '数学',
          grade: '高三',
          exam_date: '2026-03-10',
          kind: 'monthly',
          student_name: '小林',
          channel: 'cut'
        },
        image: TEST_IMAGE,
        imageRef: 'qimg:q:test-1',
        regions: [],
        text: '求导',
        answer: '2x',
        difficulty: 3,
        question_type: '解答题',
        created_at: '2026-03-10T01:00:00.000Z',
        order: 1,
        knowledge: [],
        analysis: '',
        error_tags: [],
        mastery: 0,
        wrong_count: 1
      }
    ],
    knowledge: [{ id: 5, uid: 'k-1', name: '导数', parent_id: null, subject: '数学' }],
    sessions: [],
    attempts: []
  }
}

function emptyLocal(): SyncLocalData {
  return { students: [], papers: [], knowledge: [], questions: [], sessions: [], attempts: [] }
}

function empty(): SyncSnapshot {
  return {
    format: 'cuoti-sync',
    version: 2,
    deviceId: 'dev-b',
    createdAt: '2026-01-01T00:00:00.000Z',
    counts: {},
    students: [],
    knowledge: [],
    papers: [],
    questions: [],
    sessions: [],
    attempts: []
  }
}

function clone(snapshot: SyncSnapshot): SyncSnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as SyncSnapshot
}

const nodeTransport: WebdavTransport = {
  async request(request) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 30_000)
    try {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: controller.signal
      })
      const headers: Record<string, string> = {}
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value
      })
      return { status: response.status, headers, body: await response.text() }
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw new WebdavError('timeout', '请求超时')
      throw new WebdavError('network', String(error))
    } finally {
      clearTimeout(timer)
    }
  }
}

function memoryRepo(seed: SyncLocalData) {
  const data: Record<SyncStore, any[]> = {
    students: [...seed.students],
    knowledge: [...seed.knowledge],
    papers: [...seed.papers],
    questions: [...seed.questions],
    sessions: [...seed.sessions],
    attempts: [...seed.attempts]
  }
  /** 本地图片资源（对应桌面端的 assets 表）：ref → dataURL */
  const assets = new Map<string, string>()
  for (const question of seed.questions as any[]) {
    for (const [field, refField] of [
      ['image', 'imageRef'],
      ['answerImage', 'answerImageRef']
    ] as const) {
      const ref = question?.[refField]
      const value = question?.[field]
      if (typeof ref === 'string' && ref && typeof value === 'string' && value.startsWith('data:')) assets.set(ref, value)
    }
  }
  let baseline: SyncBaseline | null = null
  let nextId = 9000
  return {
    data,
    assets,
    repo: {
      rows: (store: SyncStore) => data[store],
      put: async (store: SyncStore, row: Record<string, any>) => {
        const list = data[store]
        const id = row.id ?? nextId++
        const saved = { ...row, id }
        const at = row.id ? list.findIndex((item) => item.id === row.id) : -1
        // 新增行由 createSyncPort.apply 自己推进 rows 列表（与真实存储端口约定一致），这里只回写已有行
        if (at >= 0) list[at] = saved
        return id
      },
      remove: async (store: SyncStore, id: number) => {
        data[store] = data[store].filter((item) => item.id !== id)
      },
      getBaseline: async () => baseline,
      putBaseline: async (value: SyncBaseline) => {
        baseline = value
      },
      readAsset: async (ref: string) => assets.get(ref) ?? null,
      writeAsset: async (ref: string, dataUrl: string) => {
        if (!assets.has(ref)) assets.set(ref, dataUrl)
      }
    }
  }
}

async function resetRemote(): Promise<void> {
  await fetch(`${BASE}/__reset`, { method: 'POST' })
}

/** 假服务器记录的 PUT 次数，用来验证「跳过上传」 */
async function putCount(): Promise<number> {
  const response = await fetch(`${BASE}/__state`)
  const data = (await response.json()) as { putHits: number }
  return data.putHits
}

const AUTH_HEADERS = { Authorization: `Basic ${Buffer.from('teacher:app-pass').toString('base64')}` }

/** 读取远端任意文件的文本（不存在返回 null） */
async function rawFile(url: string): Promise<string | null> {
  const response = await fetch(url, { headers: AUTH_HEADERS })
  if (response.status !== 200) return null
  return await response.text()
}

async function remoteSnapshot(): Promise<SyncSnapshot | null> {
  const text = await rawFile(`${BASE}/dav/ok/cuoti-sync.json`)
  return text == null ? null : parseSnapshot(text)
}

async function mainHttp(): Promise<void> {
  section('四、真实 HTTP 往返')
  await resetRemote()

  const setup = memoryRepo(localData())
  const port = createSyncPort(setup.repo)

  const phases: string[] = []
  const first = await runSync(port, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a',
    onProgress: (progress) => phases.push(progress.phase)
  })
  const expectedPhases = ['checking', 'reading', 'pulling', 'merging', 'applying', 'pushing', 'done']
  check('进度覆盖全部阶段', expectedPhases.every((phase) => phases.includes(phase)), phases.join(','))
  check('首次同步标记 firstSync', first.firstSync === true)
  check('首次同步后本地数据量不变', setup.data.students.length === 2)
  const remoteAfterFirst = await remoteSnapshot()
  check('远端已生成快照', !!remoteAfterFirst && remoteAfterFirst.students.length === 2)
  check(
    '远端快照含题目且只带图片引用',
    !!remoteAfterFirst &&
      remoteAfterFirst.questions.length === 1 &&
      remoteAfterFirst.questions[0].imageRef === 'qimg:q:test-1' &&
      !('image' in remoteAfterFirst.questions[0])
  )
  check('快照不含本地 id', !!remoteAfterFirst && !('id' in (remoteAfterFirst.students[0] as Record<string, unknown>)))
  check('首次同步确实上传了', first.uploaded === true && first.pushedBytes > 0)
  check(
    '题图作为独立资源文件上传（内容是 dataURL）',
    (await rawFile(`${BASE}/dav/ok/${assetPathOf('cuoti-sync.json', 'qimg:q:test-1')}`)) === TEST_IMAGE
  )

  const putsBeforeSecond = await putCount()
  const again = await runSync(port, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a'
  })
  check('无改动时同步不产生变更', again.report.added.students === 0 && again.report.updated.students === 0)
  check('云端已一致 → 跳过上传', again.uploaded === false && again.pushedBytes === 0)
  check('跳过上传后 PUT 次数不变', (await putCount()) === putsBeforeSecond)

  // 模拟另一台设备：直接往远端塞一个学员 + 一个题目，本地再同步应被拉下来
  const other = memoryRepo(localData())
  const otherPort = createSyncPort(other.repo)
  other.data.students.push({
    id: 77,
    uid: 's-remote',
    name: '远端同学',
    grade: '高一',
    subjects: [],
    archived: false,
    created_at: '2026-04-01T00:00:00.000Z'
  })
  await runSync(otherPort, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-b',
    overwriteRemote: true
  })

  const pulled = await runSync(port, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a'
  })
  check('远端新增被拉回本地', pulled.report.added.students === 1)
  check('本地已存在该学员', setup.data.students.some((row) => row.uid === 's-remote'))
  check('拉回的行分配了新的本地 id', setup.data.students.every((row) => typeof row.id === 'number' && row.id > 0))

  // 连接测试
  const probe = await testWebdav(nodeTransport, { url: `${BASE}/dav/ok`, username: 'teacher', password: 'app-pass' })
  check('测试连接返回 207', probe.status === 207)

  const expectError = async (
    name: string,
    run: () => Promise<unknown>,
    kind: string,
    messageRe?: RegExp
  ): Promise<void> => {
    try {
      await run()
      check(name, false, '未抛出错误')
    } catch (error) {
      const actual = error instanceof WebdavError ? error.kind : 'unknown'
      const message = error instanceof Error ? error.message : ''
      const ok = actual === kind && (!messageRe || messageRe.test(message))
      check(name, ok, `实际 ${actual}：${message}`)
    }
  }

  await expectError(
    '密码错误 → 认证失败',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/ok`, username: 'teacher', password: 'wrong' }),
    'auth'
  )
  await expectError(
    '目录不存在 → not-found',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/missing`, username: 'teacher', password: 'app-pass' }),
    'not-found'
  )
  await expectError(
    '服务器不支持 WebDAV → unsupported',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/html`, username: 'teacher', password: 'app-pass' }),
    'unsupported'
  )
  await expectError(
    '写入被锁 → locked',
    () =>
      runSync(createSyncPort(memoryRepo(localData()).repo), nodeTransport, {
        url: `${BASE}/dav/locked`,
        username: 'teacher',
        password: 'app-pass',
        remotePath: 'cuoti-sync.json',
        deviceId: 'dev-a'
      }),
    'locked'
  )
  await expectError(
    '服务器拒绝过大上传 → too-large',
    () =>
      runSync(createSyncPort(memoryRepo(localData()).repo), nodeTransport, {
        url: `${BASE}/dav/toobig`,
        username: 'teacher',
        password: 'app-pass',
        remotePath: 'cuoti-sync.json',
        deviceId: 'dev-a'
      }),
    'too-large',
    /HTTP 413/
  )
  {
    const described = describeWebdavError(new WebdavError('too-large', '上传同步结果失败：上传内容过大（HTTP 413）'))
    check('too-large 提示给出调大上传上限的建议', /上传上限/.test(described.hint), described.hint)
  }
  await expectError(
    '服务器 500 → server',
    () =>
      runSync(createSyncPort(memoryRepo(localData()).repo), nodeTransport, {
        url: `${BASE}/dav/down`,
        username: 'teacher',
        password: 'app-pass',
        remotePath: 'cuoti-sync.json',
        deviceId: 'dev-a'
      }),
    'server'
  )
  await expectError(
    '响应过慢 → 超时',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/slow`, username: 'teacher', password: 'app-pass', timeoutMs: 400 }),
    'timeout'
  )

  // 远端文件坏掉的四种成因：都要归到 format，并说清是哪种情况
  const runAgainst = (area: string, timeoutMs?: number) =>
    runSync(createSyncPort(memoryRepo(localData()).repo), nodeTransport, {
      url: `${BASE}/dav/${area}`,
      username: 'teacher',
      password: 'app-pass',
      remotePath: 'cuoti-sync.json',
      deviceId: 'dev-a',
      timeoutMs
    })

  await expectError('路径指到目录（GET 207）→ format', () => runAgainst('dirfile'), 'format', /目录而不是文件/)
  await expectError('路径指到网页 → format', () => runAgainst('webpage'), 'format', /网页或目录列表/)
  await expectError('远端是空文件 → format', () => runAgainst('emptyfile'), 'format', /空文件/)
  await expectError('远端是半截 JSON → format', () => runAgainst('truncated'), 'format', /内容不完整/)
  await expectError('拉取超时 → timeout 并提示调大超时', () => runAgainst('slowget', 400), 'timeout', /拉取超时/)

  // 带 BOM 的快照（记事本另存）应被视为合法，不报格式错误
  const bom = await runAgainst('bomfile')
  check('带 BOM 的快照可以正常同步', bom.uploaded === true && bom.report.added.students === 0)

  // 并发写：第一次 PUT 412，引擎自动重拉合并后重试
  const conflictRepo = memoryRepo(localData())
  await runSync(createSyncPort(conflictRepo.repo), nodeTransport, {
    url: `${BASE}/dav/conflict`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a'
  })
  check('遇到 412 自动重试并成功', true)
}

async function assetChecks(): Promise<void> {
  section('五、题图资源分离（v2 快照）与旧快照迁移')
  {
    const area = `${BASE}/dav/assetsync`
    const baseOptions = { username: 'teacher', password: 'app-pass', remotePath: 'cuoti-sync.json' }
    const repoA = memoryRepo(localData())
    const portA = createSyncPort(repoA.repo)
    const firstA = await runSync(portA, nodeTransport, { ...baseOptions, url: area, deviceId: 'dev-a' })
    const snapTextA = (await rawFile(`${area}/cuoti-sync.json`)) ?? ''
    check(
      '同步后远端快照很小且不含 data:image',
      snapTextA.length > 0 && snapTextA.length < 4096 && !snapTextA.includes('data:image'),
      String(snapTextA.length)
    )
    check('首次同步上传了快照', firstA.uploaded === true)
    check(
      '远端资源文件内容为该图 dataURL',
      (await rawFile(`${area}/${assetPathOf('cuoti-sync.json', 'qimg:q:test-1')}`)) === TEST_IMAGE
    )

    // 全新设备 B（无本地数据、无本地图片）拉取：应下载图片资源
    const repoB = memoryRepo(emptyLocal())
    const portB = createSyncPort(repoB.repo)
    const pullB = await runSync(portB, nodeTransport, { ...baseOptions, url: area, deviceId: 'dev-b' })
    check(
      '新设备拉取后题目只带引用',
      repoB.data.questions.length === 1 &&
        repoB.data.questions[0].imageRef === 'qimg:q:test-1' &&
        !('image' in repoB.data.questions[0])
    )
    check('新设备自动下载图片资源到本地', repoB.assets.get('qimg:q:test-1') === TEST_IMAGE)
    check('拉取无改动时不重复上传快照', pullB.uploaded === false)

    // 设备 B 只改题目文字：只上传快照，不重复上传图片
    repoB.data.questions[0].text = '求导（B 修改）'
    const putBeforeB = await putCount()
    const pushB = await runSync(portB, nodeTransport, { ...baseOptions, url: area, deviceId: 'dev-b' })
    const putAfterB = await putCount()
    check('仅改题目文字时只上传快照一次（不重传图片）', pushB.uploaded === true && putAfterB === putBeforeB + 1, `${putBeforeB} → ${putAfterB}`)

    // 设备 A 拉回文字修改（本地已有图片，无需下载）
    const pullA = await runSync(portA, nodeTransport, { ...baseOptions, url: area, deviceId: 'dev-a' })
    check('另一端拉回文字修改', repoA.data.questions[0]?.text === '求导（B 修改）', String(repoA.data.questions[0]?.text))
    check('已有图片无需重新下载或上传', pullA.uploaded === false)

    // 设备 B 删除题目 → 同步后远端快照移除该题并清理旧图片
    repoB.data.questions = []
    const gcB = await runSync(portB, nodeTransport, { ...baseOptions, url: area, deviceId: 'dev-b' })
    check('删除题目后远端快照不再含该题', gcB.snapshot.questions.length === 0)
    check('删除题目后远端旧图片被清理', (await rawFile(`${area}/${assetPathOf('cuoti-sync.json', 'qimg:q:test-1')}`)) === null)
  }

  {
    // 旧版 v1 快照（图片内联）迁移：拉取 → 抬成引用 → 上传资源 + v2 快照
    const area = `${BASE}/dav/legacyv1`
    const legacySnapshot = {
      format: 'cuoti-sync',
      version: 1,
      deviceId: 'old-device',
      createdAt: '2026-01-01T00:00:00.000Z',
      counts: {},
      students: [],
      knowledge: [],
      papers: [],
      sessions: [],
      attempts: [],
      questions: [
        {
          uid: 'q-old',
          text: '旧版题',
          image: TEST_IMAGE,
          answer: '',
          regions: [],
          knowledge: [],
          error_tags: [],
          mastery: 0,
          wrong_count: 1,
          difficulty: 3,
          question_type: '解答题',
          created_at: '2026-03-01T00:00:00.000Z',
          order: 1,
          paperUid: null,
          studentUid: null,
          source: null
        }
      ]
    }
    await fetch(`${area}/cuoti-sync.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(legacySnapshot)
    })
    const repoC = memoryRepo(emptyLocal())
    const portC = createSyncPort(repoC.repo)
    const migrateC = await runSync(portC, nodeTransport, {
      url: area,
      username: 'teacher',
      password: 'app-pass',
      remotePath: 'cuoti-sync.json',
      deviceId: 'dev-c'
    })
    const migratedRef = repoC.data.questions[0]?.imageRef as string | undefined
    check(
      '旧版 v1 快照可拉取并迁移成 v2 引用',
      repoC.data.questions.length === 1 &&
        typeof migratedRef === 'string' &&
        migratedRef.startsWith('qimg:q:L') &&
        !('image' in repoC.data.questions[0]),
      String(migratedRef)
    )
    check('迁移出的图片写入本地资源', !!migratedRef && repoC.assets.get(migratedRef) === TEST_IMAGE)
    check(
      '迁移后上传 v2 快照与独立资源文件',
      migrateC.uploaded === true && (await rawFile(`${area}/${assetPathOf('cuoti-sync.json', migratedRef!)}`)) === TEST_IMAGE
    )
    const remoteLegacy = (await rawFile(`${area}/cuoti-sync.json`)) ?? ''
    check(
      '远端旧快照已升级为 v2（不再内联 dataURL）',
      remoteLegacy.includes('"version": 2') && !remoteLegacy.includes('data:image'),
      remoteLegacy.slice(0, 80)
    )

    // 另一台全新设备拉取迁移后的快照：拿到同一引用并下载图片
    const repoD = memoryRepo(emptyLocal())
    const portD = createSyncPort(repoD.repo)
    await runSync(portD, nodeTransport, {
      url: area,
      username: 'teacher',
      password: 'app-pass',
      remotePath: 'cuoti-sync.json',
      deviceId: 'dev-d'
    })
    check(
      '另一端拉到迁移后的引用并下载到图片',
      !!migratedRef && repoD.data.questions[0]?.imageRef === migratedRef && repoD.assets.get(migratedRef) === TEST_IMAGE
    )
  }
}

async function main(): Promise<void> {
  await mainHttp()
  await assetChecks()
  console.log(`\n结果：${passed} 通过，${failed} 失败`)
  if (failed) process.exitCode = 1
}

main().catch((error) => {
  console.error('\n验证脚本异常：', error)
  process.exitCode = 1
})
