import { reactive } from 'vue'
import { state } from './state'
import { saveSettings, setActiveStudent } from './settings'
import type { WebdavSettings } from '../types'
import {
  DEFAULT_REMOTE_PATH,
  DEFAULT_SYNC_TIMEOUT_MS,
  SYNC_TIMEOUT_MAX_MS,
  SYNC_TIMEOUT_MIN_MS,
  createTransport,
  describeWebdavError,
  checkWebdavUrl,
  checkRemotePath,
  normalizeSyncTimeout
} from '../utils/webdav'
import { BASELINE_KEY, dbSyncPort } from '../utils/sync/port'
import { db } from '../db'
import { runSync, testWebdav } from '../utils/sync/engine'
import { describeReport } from '../utils/sync/merge'
import type { SyncConflict, SyncPhase, SyncResult } from '../utils/sync/types'
import { newUid } from '../utils/sync/snapshot'
import { toast } from '../composables/toast'

export type SyncStage = SyncPhase | 'idle' | 'failed'

/** 明文 http 的提醒每次会话只弹一次，常驻说明留在卡片内 */
let insecureWarned = false

export const syncState = reactive({
  /** 正在同步（含测试连接） */
  running: false,
  stage: 'idle' as SyncStage,
  message: '',
  percent: 0,
  lastAt: '' as string,
  lastSummary: '' as string,
  error: '' as string,
  errorHint: '' as string,
  conflicts: [] as SyncConflict[],
  /** 上次同步是首次建立基线 */
  firstSync: false
})

function webdav() {
  return state.settings.webdav
}

/** 配置是否已填写到「可以点同步」的程度 */
export function webdavConfigured(): boolean {
  const config = webdav()
  return !!config?.url?.trim() && !!(config?.username ?? '').trim() && !!config?.password
}

/**
 * 校验 WebDAV 配置。
 *
 * 传参用于「表单还没保存」的场景（首次配置时 state.settings.webdav 尚不存在，
 * 只校验已保存值会把用户挡在「还没有配置」上）；不传则校验已保存的配置。
 */
export function validateWebdavConfig(candidate?: Partial<WebdavSettings>): { ok: boolean; error?: string; warning?: string } {
  const config = { ...defaultWebdav(), ...(webdav() ?? {}), ...(candidate ?? {}) }
  if (!config.url?.trim()) return { ok: false, error: '请填写 WebDAV 服务器地址' }
  const url = checkWebdavUrl(config.url)
  if (!url.ok) return { ok: false, error: url.error }
  if (!(config.username ?? '').trim()) return { ok: false, error: '请填写用户名' }
  if (!config.password) return { ok: false, error: '请填写密码或应用密码' }
  const file = checkRemotePath(config.remotePath || DEFAULT_REMOTE_PATH)
  if (!file.ok) return { ok: false, error: file.error }
  if (config.timeoutMs != null && (config.timeoutMs < SYNC_TIMEOUT_MIN_MS || config.timeoutMs > SYNC_TIMEOUT_MAX_MS)) {
    return { ok: false, error: '请求超时应在 10–300 秒之间' }
  }
  return { ok: true, warning: url.warning }
}

async function ensureDeviceId(): Promise<string> {
  const config = webdav()
  if (config?.deviceId) return config.deviceId
  const deviceId = newUid().slice(0, 8)
  await saveSettings({ webdav: { ...(config ?? defaultWebdav()), deviceId } })
  return deviceId
}

export function defaultWebdav(): WebdavSettings {
  return {
    url: '',
    username: '',
    password: '',
    remotePath: DEFAULT_REMOTE_PATH,
    timeoutMs: DEFAULT_SYNC_TIMEOUT_MS,
    insecure: false
  }
}

export async function saveWebdavConfig(patch: Partial<WebdavSettings>): Promise<void> {
  const base = webdav() ?? defaultWebdav()
  const next = { ...base, ...patch }
  // 换了服务器或文件名，旧的哈希基线不再适用：留着会造成「整库都像改过」的假冲突
  const targetChanged =
    (patch.url !== undefined && patch.url !== base.url) ||
    (patch.remotePath !== undefined && patch.remotePath !== base.remotePath)
  await saveSettings({ webdav: next })
  if (targetChanged) await db.remove('settings', BASELINE_KEY)
}

/** 只做连通性/认证检测，不读写数据 */
export async function testWebdavNow(): Promise<void> {
  if (syncState.running) return
  const check = validateWebdavConfig()
  if (!check.ok) {
    toast(check.error ?? '配置不完整', 'warning', 4200)
    return
  }
  const config = webdav()!
  syncState.running = true
  syncState.stage = 'checking'
  syncState.message = '正在连接服务器…'
  syncState.percent = 0
  syncState.error = ''
  syncState.errorHint = ''
  try {
    const timeoutMs = normalizeSyncTimeout(config.timeoutMs)
    const transport = createTransport({ insecure: config.insecure, timeoutMs })
    await testWebdav(transport, {
      url: config.url,
      username: config.username,
      password: config.password,
      timeoutMs
    })
    syncState.stage = 'done'
    syncState.message = '连接正常，目录可访问'
    toast('连接成功：目录可访问，可以开始同步了', 'success', 3600)
  } catch (error) {
    const detail = describeWebdavError(error)
    syncState.stage = 'failed'
    syncState.error = detail.title
    syncState.errorHint = detail.hint
    toast(detail.title, 'error', 5200)
  } finally {
    syncState.running = false
  }
}

/** 同步后的轻量刷新：只重排数组与修正当前学员，不清空用户的选择 */
function resortState(): void {
  state.students.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  state.papers.sort((a, b) => b.created_at.localeCompare(a.created_at))
  state.questions.sort((a, b) => a.order - b.order)
  state.knowledge.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  state.sessions.sort((a, b) => b.started_at.localeCompare(a.started_at))
  state.attempts.sort((a, b) => a.created_at.localeCompare(b.created_at))
  if (state.students.length && !state.students.some((s) => s.id === (state.settings.activeStudentId ?? -1))) {
    void setActiveStudent(state.students[0].id)
  }
}

export interface SyncRunOptions {
  /** 用本地数据整体覆盖远端（首次建立基线 / 远端数据损坏时用） */
  overwriteRemote?: boolean
}

export async function runWebdavSync(options: SyncRunOptions = {}): Promise<SyncResult | null> {
  if (syncState.running) return null
  const check = validateWebdavConfig()
  if (!check.ok) {
    syncState.stage = 'failed'
    syncState.error = check.error ?? '配置不完整'
    syncState.errorHint = '在设置页填好地址、用户名与密码后再同步'
    toast(check.error ?? '配置不完整', 'warning', 4200)
    return null
  }

  const config = webdav()!
  const deviceId = await ensureDeviceId()
  syncState.running = true
  syncState.stage = 'checking'
  syncState.message = '准备同步…'
  syncState.percent = 0
  syncState.error = ''
  syncState.errorHint = ''
  syncState.conflicts = []
  if (check.warning && !insecureWarned) {
    insecureWarned = true
    toast(check.warning, 'warning', 5200)
  }

  try {
    const timeoutMs = normalizeSyncTimeout(config.timeoutMs)
    const transport = createTransport({ insecure: config.insecure, timeoutMs })
    const result = await runSync(dbSyncPort, transport, {
      url: config.url,
      username: config.username,
      password: config.password,
      remotePath: config.remotePath || DEFAULT_REMOTE_PATH,
      insecure: config.insecure,
      deviceId,
      timeoutMs,
      overwriteRemote: options.overwriteRemote,
      onProgress: (progress) => {
        syncState.stage = progress.phase
        syncState.message = progress.message
        syncState.percent = progress.percent
      }
    })

    resortState()
    const summary = options.overwriteRemote
      ? '已用本地数据覆盖云端'
      : result.uploaded
        ? describeReport(result.report)
        : '云端本来就是同一份数据，未重复上传'
    await saveWebdavConfig({ lastSyncAt: new Date().toISOString(), deviceId })
    syncState.stage = 'done'
    syncState.message = result.firstSync ? `首次同步完成 · ${summary}` : `同步完成 · ${summary}`
    syncState.percent = 100
    syncState.lastAt = new Date().toISOString()
    syncState.lastSummary = summary
    syncState.conflicts = result.report.conflicts
    syncState.firstSync = result.firstSync
    toast(syncState.message, 'success', 4200)
    return result
  } catch (error) {
    const detail = describeWebdavError(error)
    syncState.stage = 'failed'
    syncState.error = detail.title
    syncState.errorHint = detail.hint
    syncState.message = ''
    toast(detail.title, 'error', 6000)
    return null
  } finally {
    syncState.running = false
  }
}
