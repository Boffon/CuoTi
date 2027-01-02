import type { Attempt, KnowledgePoint, Paper, PracticeSession, Question, Student } from '../../types'

/** 参与同步的实体集合；顺序即写入顺序（先父后子，避免外键悬空） */
export const SYNC_STORES = ['students', 'knowledge', 'papers', 'questions', 'sessions', 'attempts'] as const
export type SyncStore = (typeof SYNC_STORES)[number]

export const SYNC_STORE_LABELS: Record<SyncStore, string> = {
  students: '学员',
  knowledge: '知识点',
  papers: '试卷',
  questions: '错题',
  sessions: '重做单',
  attempts: '登记明细'
}

/**
 * 快照里的一行：跨设备身份是 `uid`，不是自增 id。
 * 外键一律换成 `xxxUid`（见 snapshot.ts），本地 id 只在本机有意义。
 */
export type SyncRow = { uid: string } & Record<string, any>

export interface SyncSnapshot {
  format: 'cuoti-sync'
  /**
   * 2：题目图片不再内联（旧版整份快照 70MB 的根源），改为随快照单独存放的资源文件；
   * 解析器仍能读取旧版 v1 快照并在合并时自动迁移（见 snapshot.ts / assets.ts）。
   */
  version: 2
  /** 生成快照的设备，仅用于溯源与冲突提示 */
  deviceId: string
  createdAt: string
  counts: Record<string, number>
  students: SyncRow[]
  knowledge: SyncRow[]
  papers: SyncRow[]
  questions: SyncRow[]
  sessions: SyncRow[]
  attempts: SyncRow[]
}

/** 上次同步完成时的逐行哈希；三个版本（本地/远端/基线）比对全靠它 */
export interface SyncBaseline {
  version: 1
  deviceId?: string
  syncedAt?: string
  hashes: Record<string, Record<string, string>>
}

export interface SyncConflict {
  store: SyncStore
  uid: string
  label: string
  /** local-wins：保留本地（默认）；remote-revived：本地删了但远端改过，恢复远端 */
  resolution: 'local-wins' | 'remote-wins'
}

export interface SyncReport {
  added: Record<string, number>
  updated: Record<string, number>
  deleted: Record<string, number>
  conflicts: SyncConflict[]
  /** 因引用对象缺失而断开的外键数量 */
  orphanRefs: number
}

/** 本地需要落库的变更；apply 由存储适配层实现 */
export interface SyncMutations {
  upserts: { store: SyncStore; row: SyncRow }[]
  deletes: { store: SyncStore; uid: string }[]
}

export interface SyncPlan {
  /** 合并后的完整快照 —— 既是本地下一步的状态，也是要推给远端的文件 */
  merged: SyncSnapshot
  mutations: SyncMutations
  report: SyncReport
}

export interface SyncLocalData {
  students: Student[]
  knowledge: KnowledgePoint[]
  papers: Paper[]
  questions: Question[]
  sessions: PracticeSession[]
  attempts: Attempt[]
}

export interface SyncPort {
  /** 读取本地数据；实现方负责给缺少 uid 的行补写并持久化 */
  read(): Promise<SyncLocalData>
  /** 应用合并结果（增/改/删），完成后本地状态即为 merged 快照 */
  apply(plan: SyncPlan): Promise<void>
  readBaseline(): Promise<SyncBaseline | null>
  writeBaseline(baseline: SyncBaseline): Promise<void>
  /** 读取一张外置题目图片（dataURL）；本地没有返回 null */
  readAsset(ref: string): Promise<string | null>
  /** 写入一张外置题目图片（dataURL）；本地已有可跳过 */
  writeAsset(ref: string, dataUrl: string): Promise<void>
}

export interface WebdavResponse {
  status: number
  headers: Record<string, string>
  body: string
}

export interface WebdavTransport {
  request(request: {
    method: string
    url: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
  }): Promise<WebdavResponse>
}

export type SyncPhase =
  | 'checking'
  | 'reading'
  | 'pulling'
  | 'merging'
  | 'applying'
  | 'pushing'
  | 'done'

export interface SyncProgress {
  phase: SyncPhase
  message: string
  /** 0~100，用于进度条 */
  percent: number
}

export interface SyncOptions {
  url: string
  username: string
  password: string
  remotePath: string
  insecure?: boolean
  deviceId: string
  timeoutMs?: number
  /** 把本地状态整体覆盖到远端（首次建立基线用），不做合并 */
  overwriteRemote?: boolean
  onProgress?: (progress: SyncProgress) => void
}

export interface SyncResult {
  report: SyncReport
  /** 本次同步后远端快照的摘要 */
  snapshot: SyncSnapshot
  pushedBytes: number
  pulledBytes: number
  /** 远端此前没有快照文件（首次同步） */
  firstSync: boolean
  /** 是否真的上传了（远端已是最新时会跳过 PUT） */
  uploaded: boolean
  durationMs: number
}
