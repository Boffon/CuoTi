import { db } from '../db'
import type { KnowledgePoint, Paper, Question, QuestionSource } from '../types'
import { contextOf, emptySource, normalizeSource, sourceOfPaper } from '../utils/snapshot'
import { reviewForMastery, todayKey } from '../utils/practice'
import { state, ui } from './state'
import { cadenceOf, nextLessonDate } from './cadence'

function withoutId<T extends { id: number }>(value: T): Omit<T, 'id'> {
  const { id: _ignored, ...rest } = value
  return rest
}

/** 结构化内容是 Vue 响应式代理，写入数据库前转成纯 JSON */
function toPlainContent(content: Question['content']): Question['content'] {
  return content ? (JSON.parse(JSON.stringify(content)) as NonNullable<Question['content']>) : undefined
}

function toPlainAnswerBlocks(blocks: Question['answerBlocks']): Question['answerBlocks'] {
  return blocks?.length ? (JSON.parse(JSON.stringify(blocks)) as NonNullable<Question['answerBlocks']>) : undefined
}

function toPlainRegions(regions: Question['regions']): Question['regions'] {
  return (regions ?? []).map((region) => ({ page: region.page, x: region.x, y: region.y, w: region.w, h: region.h }))
}

function nextOrder(): number {
  return state.questions.reduce((max, q) => Math.max(max, q.order), 0) + 1
}

export function paperOf(question: Question): Paper | undefined {
  return question.paper_id == null ? undefined : state.papers.find((p) => p.id === question.paper_id)
}

/** 题目的来源上下文（快照优先，试卷缺失时仍可用） */
export function contextOfQuestion(question: Question): QuestionSource {
  return contextOf(question, state.papers)
}

export function studentOf(question: Question) {
  return question.student_id == null ? undefined : state.students.find((s) => s.id === question.student_id)
}

export interface CreateQuestionInput extends Partial<Question> {
  /** 冗余姓名，独立错题或试卷已删时仍能显示归属 */
  studentName?: string
  channel?: QuestionSource['channel']
  /** 无试卷题目（截图速存）的科目，写入 source 快照 */
  subject?: string
}

export async function createQuestion(input: CreateQuestionInput): Promise<Question> {
  const paper = input.paper_id != null ? state.papers.find((p) => p.id === input.paper_id) : undefined
  const channel = input.channel ?? (input.regions?.length ? 'cut' : 'quick')
  const source =
    input.source ??
    (paper
      ? sourceOfPaper(paper, channel, input.studentName)
      : emptySource({
          channel,
          subject: (input.subject ?? '').trim(),
          student_name: input.studentName ?? ''
        }))
  const studentId = input.student_id ?? paper?.student_id ?? ui.activeStudentId ?? null
  const question: Question = {
    id: 0,
    paper_id: input.paper_id ?? null,
    student_id: studentId,
    source,
    image: input.image ?? '',
    regions: toPlainRegions(input.regions ?? []),
    text: input.text ?? '',
    answer: input.answer ?? '',
    answerImage: input.answerImage,
    answerBlocks: toPlainAnswerBlocks(input.answerBlocks),
    difficulty: input.difficulty ?? 3,
    question_type: input.question_type ?? '其他',
    created_at: new Date().toISOString(),
    order: nextOrder(),
    knowledge: [...(input.knowledge ?? [])],
    analysis: input.analysis ?? '',
    content: toPlainContent(input.content),
    image_scale: input.image_scale,
    error_tags: [...(input.error_tags ?? [])],
    mastery: input.mastery ?? 0,
    wrong_count: input.wrong_count ?? 1,
    last_wrong_at: input.last_wrong_at ?? todayKey(),
    // 新错题排到「下次课」复查，形成课次循环的起点
    review: input.review ?? reviewForMastery(0, cadenceOf(), todayKey(), nextLessonDate(studentId)),
    starred: input.starred
  }
  const id = await db.put('questions', withoutId(question))
  question.id = id
  state.questions.push(question)
  return question
}


export async function updateQuestion(id: number, patch: Partial<Question>): Promise<void> {
  const index = state.questions.findIndex((q) => q.id === id)
  if (index < 0) return
  const next: Question = { ...state.questions[index], ...patch, id }
  next.regions = toPlainRegions(next.regions)
  next.knowledge = [...next.knowledge]
  next.error_tags = [...(next.error_tags ?? [])]
  next.content = toPlainContent(next.content)
  next.answerBlocks = toPlainAnswerBlocks(next.answerBlocks)
  next.source = next.source && typeof next.source === 'object' ? { ...next.source } : normalizeSource(next, state.papers)
  state.questions[index] = next
  // 浏览器后端用 IndexedDB，无法克隆 Vue 响应式代理（review 等嵌套对象）：
  // 写库前统一转成纯 JSON，与桌面端 Rust 侧的行为保持一致
  await db.put('questions', JSON.parse(JSON.stringify(next)) as Question)
}

export async function deleteQuestion(id: number): Promise<void> {
  state.questions = state.questions.filter((q) => q.id !== id)
  await db.remove('questions', id)
  if (ui.activeQuestionId === id) ui.activeQuestionId = null
  ui.exportIds = ui.exportIds.filter((x) => x !== id)
  ui.reviewIds = ui.reviewIds.filter((x) => x !== id)
}

/** 批量更新（批量改错因/掌握度/学员归属时用，避免逐条 await 卡顿） */
export async function updateQuestions(ids: number[], patch: Partial<Question>): Promise<void> {
  for (const id of ids) await updateQuestion(id, patch)
}

/** 截图速存题（未关联试卷）在全部速存题中的序号，从 1 开始，按录入顺序 */
export function quickIndexOf(question: Question): number {
  return state.questions.filter((q) => q.paper_id == null && q.order <= question.order).length
}

/** 全部未关联试卷的题 */
export function quickQuestions(): Question[] {
  return state.questions.filter((q) => q.paper_id == null)
}

/** 某学员名下的错题 */
export function questionsOfStudent(studentId: number | null): Question[] {
  if (studentId == null) return state.questions
  return state.questions.filter((q) => q.student_id === studentId)
}

export async function addKnowledgePoint(name: string, subject: string): Promise<KnowledgePoint> {
  const existing = state.knowledge.find((k) => k.name === name && k.subject === subject)
  if (existing) return existing
  const row: KnowledgePoint = { id: 0, name, parent_id: null, subject }
  const id = await db.put('knowledge', withoutId(row))
  row.id = id
  state.knowledge.push(row)
  state.knowledge.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  return row
}

/** 兼容旧数据：补齐新增字段（不写库，等下次编辑时自然落盘） */
export function normalizeLoadedQuestion(question: Question): Question {
  return {
    ...question,
    paper_id: question.paper_id ?? null,
    student_id: question.student_id ?? null,
    source: normalizeSource(question, state.papers),
    knowledge: question.knowledge ?? [],
    analysis: question.analysis ?? '',
    error_tags: question.error_tags ?? [],
    mastery: question.mastery ?? 0,
    wrong_count: question.wrong_count ?? 1
  }
}
