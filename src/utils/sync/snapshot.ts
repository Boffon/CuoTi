import type { SyncLocalData, SyncRow, SyncSnapshot, SyncStore } from './types'
import { SYNC_STORES } from './types'
import { hashValue, stableStringify } from './stable'

/** 生成跨设备稳定标识；优先用 crypto.randomUUID，老 WebView 退化为时间 + 随机 */
export function newUid(): string {
  const cryptoRef = (globalThis as { crypto?: Crypto }).crypto
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID()
  const random = Math.random().toString(16).slice(2, 10)
  return `${Date.now().toString(16)}-${random}`
}

export function emptySnapshot(deviceId: string): SyncSnapshot {
  return {
    format: 'cuoti-sync',
    version: 2,
    deviceId,
    createdAt: new Date().toISOString(),
    counts: {},
    students: [],
    knowledge: [],
    papers: [],
    questions: [],
    sessions: [],
    attempts: []
  }
}

/** 本地数据 → 规范快照：去自增 id、补 uid、外键换成 uid */
export function toCanonical(data: SyncLocalData, deviceId: string): SyncSnapshot {
  const studentUid = new Map<number, string>()
  const paperUid = new Map<number, string>()
  const knowledgeUid = new Map<number, string>()
  const questionUid = new Map<number, string>()
  const sessionUid = new Map<number, string>()

  for (const row of data.students) if (row.uid) studentUid.set(row.id, row.uid)
  for (const row of data.papers) if (row.uid) paperUid.set(row.id, row.uid)
  for (const row of data.knowledge) if (row.uid) knowledgeUid.set(row.id, row.uid)
  for (const row of data.questions) if (row.uid) questionUid.set(row.id, row.uid)
  for (const row of data.sessions) if (row.uid) sessionUid.set(row.id, row.uid)

  const ref = (map: Map<number, string>, id: number | null | undefined): string | null =>
    id == null ? null : map.get(id) ?? null

  const snapshot: SyncSnapshot = {
    format: 'cuoti-sync',
    version: 2,
    deviceId,
    createdAt: new Date().toISOString(),
    counts: {},
    students: data.students.map((row) => {
      const { id, ...rest } = row
      return { uid: row.uid!, ...plain(rest) }
    }),
    knowledge: data.knowledge.map((row) => {
      const { id, parent_id, ...rest } = row
      return { uid: row.uid!, ...plain(rest), parentUid: ref(knowledgeUid, parent_id) }
    }),
    papers: data.papers.map((row) => {
      const { id, student_id, ...rest } = row
      return { uid: row.uid!, ...plain(rest), studentUid: ref(studentUid, student_id) }
    }),
    questions: data.questions.map((row) => {
      // v2：快照不再内联图片 dataURL（旧版整份 70MB 的根源），只带外置资源引用
      // imageRef / answerImageRef；原图与答案图由同步引擎按引用单独上传、下载。
      // 注意不能直接解构 row.image：题目对象上的 image / answerImage 是不可枚举的惰性 getter，
      // 直接取值会把整库原图读进内存；plain(row)（JSON 克隆）只读可枚举属性，天然跳过它们。
      const copied = plain(row) as unknown as Record<string, unknown>
      const { id, paper_id, student_id, source, ...rest } = copied as {
        id?: number
        paper_id?: number | null
        student_id?: number | null
        source?: Record<string, unknown> | null
        [key: string]: unknown
      }
      void id
      delete rest.image
      delete rest.answerImage
      const sourceRest = source && typeof source === 'object' ? (plain(source) as Record<string, unknown>) : null
      const paperIdInSource =
        sourceRest && typeof sourceRest.paper_id === 'number' ? (sourceRest.paper_id as number) : null
      return {
        uid: row.uid!,
        ...rest,
        paperUid: ref(paperUid, paper_id ?? null),
        studentUid: ref(studentUid, student_id ?? null),
        source: sourceRest
          ? { ...sourceRest, paper_id: null, sourcePaperUid: ref(paperUid, paperIdInSource) }
          : null
      }
    }),
    sessions: data.sessions.map((row) => {
      const { id, student_id, question_ids, ...rest } = row
      return {
        uid: row.uid!,
        ...plain(rest),
        studentUid: ref(studentUid, student_id),
        questionUids: (question_ids ?? []).map((qid) => questionUid.get(qid) ?? null)
      }
    }),
    attempts: data.attempts.map((row) => {
      const { id, session_id, question_id, student_id, ...rest } = row
      return {
        uid: row.uid!,
        ...plain(rest),
        sessionUid: ref(sessionUid, session_id),
        questionUid: ref(questionUid, question_id),
        studentUid: ref(studentUid, student_id)
      }
    })
  }

  snapshot.counts = countsOf(snapshot)
  return snapshot
}

/** 浏览器端对象可能是 Vue 响应式代理，写库/序列化前统一转纯 JSON */
export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function countsOf(snapshot: SyncSnapshot): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const store of SYNC_STORES) counts[store] = snapshot[store].length
  return counts
}

export class SnapshotFormatError extends Error {}

/** 出错时附上「看到的开头」，方便用户判断远端到底是什么东西 */
function peek(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  const head = flat.slice(0, 32)
  return flat.length > 32 ? `${head}…` : head
}

/**
 * 解析远端文件。
 * 容错策略：结构性问题直接报错（不猜），单行问题只丢该行，保证不会写坏本地库。
 *
 * 报错文案要能直接指导处理，所以按「远端到底给了什么」分四类：
 * 空文件 / 网页或目录列表 / 半截 JSON / 其它非 JSON。
 */
export function parseSnapshot(input: unknown): SyncSnapshot {
  let value = input
  if (typeof input === 'string') {
    // 记事本另存为 UTF-8 会加 BOM，JSON.parse 不认；先剥掉再判
    const text = input.replace(/^\uFEFF/, '')
    if (!text.trim()) {
      throw new SnapshotFormatError('远端快照是空文件：上次上传可能中断了，请重新同步或用「用本地覆盖云端」重建')
    }
    try {
      value = JSON.parse(text)
    } catch {
      if (/^</.test(text.trim())) {
        throw new SnapshotFormatError('远端返回的是网页或目录列表，不是同步快照：请检查快照文件名是否漏写，地址是否指到了网页/目录')
      }
      if (/^[{[]/.test(text.trim())) {
        throw new SnapshotFormatError(
          `远端快照内容不完整（读到 ${text.length} 字节，开头「${peek(text)}」）：上次上传可能被中断，请重新同步或用「用本地覆盖云端」重建`
        )
      }
      throw new SnapshotFormatError(`远端文件不是合法的 JSON（开头「${peek(text)}」），可能不是知错生成的快照`)
    }
  }
  if (!value || typeof value !== 'object') throw new SnapshotFormatError('远端快照内容为空')
  const raw = value as Record<string, unknown>
  if (raw.format !== 'cuoti-sync') {
    throw new SnapshotFormatError('远端文件不是知错同步快照（format 不匹配）')
  }
  // v1：图片内联在题目行里的旧快照（合并时会自动迁移成 v2 引用）；v2：图片为单独资源文件
  const version = Number(raw.version)
  if (version !== 1 && version !== 2) {
    throw new SnapshotFormatError(`远端快照版本 ${String(raw.version)} 不受支持，请升级应用`)
  }

  const snapshot = emptySnapshot(typeof raw.deviceId === 'string' ? raw.deviceId : 'unknown')
  snapshot.createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString()

  for (const store of SYNC_STORES) {
    const rows = raw[store]
    if (rows == null) continue
    if (!Array.isArray(rows)) throw new SnapshotFormatError(`远端快照的 ${store} 字段结构不正确`)
    const seen = new Set<string>()
    const kept: SyncRow[] = []
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const uid = (row as SyncRow).uid
      if (typeof uid !== 'string' || !uid.trim()) continue
      if (seen.has(uid)) continue
      seen.add(uid)
      kept.push({ ...(row as SyncRow), uid })
    }
    snapshot[store] = kept
  }

  snapshot.counts = countsOf(snapshot)
  return snapshot
}

export function indexOf(snapshot: SyncSnapshot): Record<SyncStore, Map<string, SyncRow>> {
  const index = {} as Record<SyncStore, Map<string, SyncRow>>
  for (const store of SYNC_STORES) index[store] = new Map(snapshot[store].map((row) => [row.uid, row]))
  return index
}

/**
 * 两组逐行哈希是否完全一致（用来判断「远端已经是同一份数据」，
 * 一致就跳过上传——每次同步都全量 PUT 几十 MB 是超时的主要来源）。
 */
export function sameHashes(
  a: Record<string, Record<string, string>>,
  b: Record<string, Record<string, string>>
): boolean {
  const stores = Object.keys(a)
  if (stores.length !== Object.keys(b).length) return false
  for (const store of stores) {
    const left = a[store]
    const right = b[store]
    if (!left || !right) return false
    const uids = Object.keys(left)
    if (uids.length !== Object.keys(right).length) return false
    for (const uid of uids) {
      if (left[uid] !== right[uid]) return false
    }
  }
  return true
}

export function hashesOf(snapshot: SyncSnapshot): Record<string, Record<string, string>> {
  const hashes: Record<string, Record<string, string>> = {}
  for (const store of SYNC_STORES) {
    const bucket: Record<string, string> = {}
    for (const row of snapshot[store]) bucket[row.uid] = hashValue(row)
    hashes[store] = bucket
  }
  return hashes
}

export function serializeSnapshot(snapshot: SyncSnapshot): string {
  // 不排序键：快照按固定顺序生成，人工排查时更接近数据原貌
  return JSON.stringify(snapshot, null, 1)
}

export function snapshotSize(snapshot: SyncSnapshot): number {
  return stableStringify(snapshot).length
}
