import { db } from '../db'
import type { Question, QuestionSource } from '../types'
import { todayKey } from '../utils/practice'
import { attachLazyImages } from '../utils/questionImages'
import { contextOf } from '../utils/snapshot'
import { newUid } from '../utils/sync/snapshot'
import { plainQuestionForStorage } from './questionRepo'
import { updateQuestion } from './questions'
import { state } from './state'

export type ShareStatus = 'success' | 'skipped' | 'failed'

export interface ShareQuestionResult {
  studentId: number
  studentName: string
  status: ShareStatus
  /** 结果说明：成功提示 / 跳过或失败的原因 */
  reason: string
  /** 成功时新建的题目 id */
  questionId?: number
}

/** 题目的「同源标识」：副本沿用原题的 origin_uid，原题用自身 uid；用于判断某学员是否已拥有同一道题 */
export function questionOriginOf(question: Pick<Question, 'uid' | 'origin_uid'>): string {
  return question.origin_uid || question.uid || ''
}

/** 某学员是否已经拥有这道题（原题本身或同一来源的副本） */
export function studentOwnsQuestion(studentId: number, origin: string): boolean {
  if (!origin) return false
  return state.questions.some((q) => q.student_id === studentId && questionOriginOf(q) === origin)
}

function cloneJson<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as T)
}

/**
 * 把一道题批量设置到多名其他学员的错题本：
 * - 复用原题内容：题干 / 选项（text、content）、答案（answer、answerBlocks）、解析、知识点、题型、难度、错因、原图宽度配置；
 * - 图片不重复存储：副本直接沿用原题的 imageRef / answerImageRef，共用同一份 assets（不重传、不重新识别）；
 * - 学习进度按学员各自独立：掌握度从「未掌握」开始、做错次数记 1、最近做错日期记今天；
 * - 已拥有该题（原题或之前设置过的副本）的学员跳过；学员不存在或写库异常记为失败；每人互不影响。
 * 返回顺序与传入的 studentIds 一致（重复 id 自动去重）。
 */
export async function shareQuestionToStudents(questionId: number, studentIds: number[]): Promise<ShareQuestionResult[]> {
  const targets = Array.from(new Set(studentIds))
  const findSource = (): Question | undefined => state.questions.find((q) => q.id === questionId)
  let source = findSource()
  if (!source) {
    return targets.map((studentId) => ({
      studentId,
      studentName: state.students.find((s) => s.id === studentId)?.name ?? `学员 #${studentId}`,
      status: 'failed' as const,
      reason: '原题目不存在（可能已被删除）'
    }))
  }

  const sourceOwnerId = source.student_id
  // 同源标识必须在设备间稳定：原题还没有 uid 时先生成并落库（平时由首次同步补）
  if (!source.uid) {
    await updateQuestion(source.id, { uid: newUid() })
    source = findSource() ?? source
  }
  const origin = questionOriginOf(source)
  const sourceCtx = contextOf(source, state.papers)
  let nextOrder = state.questions.reduce((max, q) => Math.max(max, q.order), 0) + 1
  const results: ShareQuestionResult[] = []

  for (const studentId of targets) {
    const student = state.students.find((s) => s.id === studentId)
    if (!student) {
      results.push({
        studentId,
        studentName: `学员 #${studentId}`,
        status: 'failed',
        reason: '学员不存在（可能已被删除）'
      })
      continue
    }
    if (sourceOwnerId != null && studentId === sourceOwnerId) {
      results.push({ studentId, studentName: student.name, status: 'skipped', reason: '该学员已拥有原题' })
      continue
    }
    if (studentOwnsQuestion(studentId, origin)) {
      results.push({ studentId, studentName: student.name, status: 'skipped', reason: '该学员已拥有该题' })
      continue
    }
    try {
      const nextSource: QuestionSource = {
        ...sourceCtx,
        // 副本属于目标学员自己的「独立错题」：不挂到原学员的试卷上，但保留学科 / 年级 / 卷名等来源快照
        paper_id: null,
        student_name: student.name
      }
      const copy: Question = {
        id: 0,
        uid: newUid(),
        origin_uid: origin,
        paper_id: null,
        student_id: studentId,
        source: nextSource,
        image: '',
        imageRef: source.imageRef,
        regions: [],
        text: source.text,
        answer: source.answer,
        answerImageRef: source.answerImageRef,
        answerBlocks: cloneJson(source.answerBlocks),
        content: cloneJson(source.content),
        difficulty: source.difficulty,
        question_type: source.question_type,
        created_at: new Date().toISOString(),
        order: nextOrder,
        knowledge: [...source.knowledge],
        analysis: source.analysis,
        image_scale: source.image_scale,
        error_tags: [...source.error_tags],
        mastery: 0,
        wrong_count: 1,
        last_wrong_at: todayKey()
      }
      // 原图 / 答案图沿用同一 ref：attachLazyImages 直接复用 assets 缓存，不产生新图片资源
      attachLazyImages(copy)
      const stored = plainQuestionForStorage(copy) as Record<string, unknown>
      delete stored.id
      const id = await db.put('questions', stored as unknown as Question)
      copy.id = id
      state.questions.push(copy)
      nextOrder += 1
      results.push({ studentId, studentName: student.name, status: 'success', reason: '已加入错题本', questionId: id })
    } catch (error) {
      results.push({
        studentId,
        studentName: student.name,
        status: 'failed',
        reason: `写入失败：${(error as Error)?.message || '未知错误'}`
      })
    }
  }
  return results
}
