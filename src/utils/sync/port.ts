import { db } from '../../db'
import { state } from '../../store/state'
import { migrateInlineQuestionImages, releaseImageAsset, removeQuestionAssets } from '../../store/questionRepo'
import { QUESTION_IMAGE_FIELDS, imageRefOf, readImageAsset, writeImageAsset } from '../questionImages'
import { newUid, plain } from './snapshot'
import type { SyncBaseline, SyncLocalData, SyncPlan, SyncPort, SyncRow, SyncStore } from './types'
import { SYNC_STORES } from './types'

export const BASELINE_KEY = 'sync-baseline'

export type AnyRow = { id?: number; uid?: string } & Record<string, any>

/**
 * 同步所需的存储能力。抽成接口后，桌面/浏览器/内存测试三种实现共用同一套
 * 落库逻辑，合并结果怎么写进库这件事只需要验证一遍。
 */
export interface SyncRepo {
  rows(store: SyncStore): AnyRow[]
  put(store: SyncStore, row: Record<string, any>): Promise<number>
  remove(store: SyncStore, id: number): Promise<void>
  getBaseline(): Promise<SyncBaseline | null>
  putBaseline(baseline: SyncBaseline): Promise<void>
  /** 读取一张本地题目图片（dataURL）；不存在返回 null */
  readAsset(ref: string): Promise<string | null>
  /** 写入一张本地题目图片（dataURL）；已存在可跳过 */
  writeAsset(ref: string, dataUrl: string): Promise<void>
}

function ref(index: Record<SyncStore, Map<string, number>>, store: SyncStore, uid: unknown): number | null {
  if (typeof uid !== 'string' || !uid) return null
  return index[store].get(uid) ?? null
}

function toPaper(row: SyncRow, index: Record<SyncStore, Map<string, number>>): Record<string, any> {
  const { studentUid, ...rest } = row
  return { ...rest, student_id: ref(index, 'students', studentUid) }
}

function toKnowledge(row: SyncRow, index: Record<SyncStore, Map<string, number>>): Record<string, any> {
  const { parentUid, ...rest } = row
  return { ...rest, parent_id: ref(index, 'knowledge', parentUid) }
}

function toQuestion(row: SyncRow, index: Record<SyncStore, Map<string, number>>): Record<string, any> {
  const { paperUid, studentUid, source, ...rest } = row
  let nextSource = source
  if (source && typeof source === 'object') {
    const { sourcePaperUid, ...sourceRest } = source as Record<string, any>
    nextSource = { ...sourceRest, paper_id: ref(index, 'papers', sourcePaperUid) }
  }
  return {
    ...rest,
    paper_id: ref(index, 'papers', paperUid),
    student_id: ref(index, 'students', studentUid),
    source: nextSource
  }
}

function toSession(row: SyncRow, index: Record<SyncStore, Map<string, number>>): Record<string, any> {
  const { studentUid, questionUids, ...rest } = row
  const ids = Array.isArray(questionUids) ? (questionUids as unknown[]) : []
  return {
    ...rest,
    student_id: ref(index, 'students', studentUid),
    question_ids: ids.map((uid) => ref(index, 'questions', uid)).filter((id): id is number => id != null)
  }
}

function toAttempt(row: SyncRow, index: Record<SyncStore, Map<string, number>>): Record<string, any> {
  const { sessionUid, questionUid, studentUid, ...rest } = row
  return {
    ...rest,
    session_id: ref(index, 'sessions', sessionUid),
    question_id: ref(index, 'questions', questionUid),
    student_id: ref(index, 'students', studentUid)
  }
}

const MATERIALIZERS: Record<
  SyncStore,
  (row: SyncRow, index: Record<SyncStore, Map<string, number>>) => Record<string, any>
> = {
  students: (row) => ({ ...row }),
  knowledge: toKnowledge,
  papers: toPaper,
  questions: toQuestion,
  sessions: toSession,
  attempts: toAttempt
}

export function createSyncPort(repo: SyncRepo): SyncPort {
  /** 首次同步给所有行补 uid 并立即落库，保证下次同步身份不变 */
  async function ensureUids(): Promise<void> {
    for (const store of SYNC_STORES) {
      for (const row of repo.rows(store)) {
        if (row.uid) continue
        row.uid = newUid()
        await repo.put(store, plain(row))
      }
    }
  }

  function buildIndex(): Record<SyncStore, Map<string, number>> {
    const index = {} as Record<SyncStore, Map<string, number>>
    for (const store of SYNC_STORES) {
      index[store] = new Map(
        repo
          .rows(store)
          .filter((row) => row.uid)
          .map((row) => [row.uid as string, row.id as number])
      )
    }
    return index
  }

  async function removeRow(store: SyncStore, row: AnyRow): Promise<void> {
    await repo.remove(store, row.id as number)
    const list = repo.rows(store)
    const at = list.findIndex((item) => item.id === row.id)
    if (at >= 0) list.splice(at, 1)
  }

  /** 删除试卷只断引用，不删题目 —— 与「删除试卷」按钮的语义保持一致 */
  async function detachPaper(paperId: number): Promise<void> {
    for (const question of repo.rows('questions').filter((q) => q.paper_id === paperId)) {
      question.paper_id = null
      if (question.source) question.source.paper_id = null
      await repo.put('questions', plain(question))
    }
  }

  async function detachStudent(studentId: number): Promise<void> {
    const patches: [SyncStore, string][] = [
      ['papers', 'student_id'],
      ['questions', 'student_id'],
      ['sessions', 'student_id'],
      ['attempts', 'student_id']
    ]
    for (const [store, field] of patches) {
      for (const row of repo.rows(store).filter((item) => item[field] === studentId)) {
        row[field] = null
        await repo.put(store, plain(row))
      }
    }
  }

  async function detachQuestion(questionId: number): Promise<void> {
    for (const session of repo.rows('sessions').filter((s) => (s.question_ids ?? []).includes(questionId))) {
      session.question_ids = (session.question_ids as number[]).filter((id) => id !== questionId)
      await repo.put('sessions', plain(session))
    }
  }

  return {
    async read(): Promise<SyncLocalData> {
      await ensureUids()
      return {
        students: repo.rows('students') as SyncLocalData['students'],
        knowledge: repo.rows('knowledge') as SyncLocalData['knowledge'],
        papers: repo.rows('papers') as SyncLocalData['papers'],
        questions: repo.rows('questions') as SyncLocalData['questions'],
        sessions: repo.rows('sessions') as SyncLocalData['sessions'],
        attempts: repo.rows('attempts') as SyncLocalData['attempts']
      }
    },

    async apply(plan: SyncPlan): Promise<void> {
      const index = buildIndex()
      const { deletes, upserts } = plan.mutations

      // 1) 删除：先子后父，逐类清理引用，避免留下悬空外键
      const deleteOrder: SyncStore[] = ['attempts', 'sessions', 'questions', 'papers', 'knowledge', 'students']
      for (const store of deleteOrder) {
        for (const { store: target, uid } of deletes) {
          if (target !== store) continue
          const row = repo.rows(store).find((item) => item.uid === uid)
          if (!row) continue
          const id = row.id as number
          if (store === 'papers') await detachPaper(id)
          if (store === 'students') await detachStudent(id)
          if (store === 'questions') await detachQuestion(id)
          if (store === 'sessions') {
            for (const attempt of repo.rows('attempts').filter((a) => a.session_id === id)) {
              await removeRow('attempts', attempt)
            }
          }
          await removeRow(store, row)
          index[store].delete(uid)
        }
      }

      // 2) 写入：父表先写，子表才能解析到新 id
      const knowledgeNeedsParent: SyncRow[] = []
      for (const store of SYNC_STORES) {
        for (const { store: target, row } of upserts) {
          if (target !== store) continue
          const entity = MATERIALIZERS[store](row, index) as AnyRow
          const existingId = index[store].get(row.uid)
          if (store === 'knowledge' && row.parentUid) knowledgeNeedsParent.push(row)
          if (existingId != null) {
            entity.id = existingId
            await repo.put(store, plain(entity))
            const list = repo.rows(store)
            const at = list.findIndex((item) => item.id === existingId)
            if (at >= 0) list[at] = entity
            else list.push(entity)
          } else {
            delete entity.id
            const newId = await repo.put(store, plain(entity))
            entity.id = newId
            repo.rows(store).push(entity)
            index[store].set(row.uid, newId)
          }
        }
      }

      // 3) 知识点的父子关系可能跨越写入顺序，补一遍
      for (const row of knowledgeNeedsParent) {
        const parentId = ref(index, 'knowledge', row.parentUid)
        if (parentId == null) continue
        const ownId = index.knowledge.get(row.uid)
        if (ownId == null) continue
        const local = repo.rows('knowledge').find((item) => item.id === ownId)
        if (!local || local.parent_id === parentId) continue
        local.parent_id = parentId
        await repo.put('knowledge', plain(local))
      }

    },

    readBaseline: () => repo.getBaseline(),

    async writeBaseline(baseline: SyncBaseline): Promise<void> {
      await repo.putBaseline(plain(baseline))
    },

    readAsset: (ref) => repo.readAsset(ref),
    writeAsset: (ref, dataUrl) => repo.writeAsset(ref, dataUrl)
  }
}

const basePort = createSyncPort({
  rows: (store) => state[store] as unknown as AnyRow[],
  put: async (store, row) => {
    // 远端整行覆盖题目时，旧图片 ref 被替换或移除：清掉不再被引用的资源，避免留下孤儿图片。
    // 仍被其他题目共用（旧版快照迁移出来的同图）时只解除本行引用。
    if (store === 'questions' && typeof row.id === 'number') {
      const existing = state.questions.find((item) => item.id === row.id)
      if (existing) {
        for (const field of QUESTION_IMAGE_FIELDS) {
          const oldRef = imageRefOf(existing, field)
          const nextRef = row[field === 'image' ? 'imageRef' : 'answerImageRef']
          if (oldRef && nextRef !== oldRef) await releaseImageAsset(oldRef, existing.id)
        }
      }
    }
    return db.put(store, row)
  },
  remove: async (store, id) => {
    // 题目被同步删除时，一并清理它的图片资源
    if (store === 'questions') {
      const question = state.questions.find((item) => item.id === id)
      if (question) await removeQuestionAssets(question)
    }
    await db.remove(store, id)
  },
  getBaseline: () => db.get<{ key: string; value: SyncBaseline }>('settings', BASELINE_KEY).then((row) => row?.value ?? null),
  putBaseline: async (baseline) => {
    await db.put('settings', { key: BASELINE_KEY, value: baseline })
  },
  readAsset: (ref) => readImageAsset(ref),
  writeAsset: (ref, dataUrl) => writeImageAsset(ref, dataUrl)
})

/** 桌面 / 浏览器共用：读写真实数据库（SQLite 或 IndexedDB） */
export const dbSyncPort: SyncPort = {
  async read() {
    // 快照 v2 只带图片引用：先把仍内联在题目行里的旧图搬进 assets，保证每道题都有 imageRef
    await migrateInlineQuestionImages()
    return basePort.read()
  },
  async apply(plan) {
    await basePort.apply(plan)
    // 写回后给题目挂回惰性图片 getter（图片已由引擎在 apply 前写入 assets）
    await migrateInlineQuestionImages()
  },
  readAsset: (ref) => basePort.readAsset(ref),
  writeAsset: (ref, dataUrl) => basePort.writeAsset(ref, dataUrl),
  readBaseline: () => basePort.readBaseline(),
  writeBaseline: (baseline) => basePort.writeBaseline(baseline)
}
