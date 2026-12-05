import { db, repositories } from '../db'
import type { Paper, PaperKind, QuestionSource } from '../types'
import { normalizeSource, sourceOfPaper } from '../utils/snapshot'
import { todayKey } from '../utils/practice'
import { state, ui } from './state'
import { updateQuestion } from './questions'

function withoutId<T extends { id: number }>(value: T): Omit<T, 'id'> {
  const { id: _ignored, ...rest } = value
  return rest
}

export interface CreatePaperInput {
  title: string
  subject: string
  grade: string
  page_count: number
  student_id?: number | null
  student_name?: string
  kind?: PaperKind
  exam_date?: string
  score?: number
  full_score?: number
  note?: string
  source_name?: string
  source_type?: Paper['source_type']
  file: ArrayBuffer
  /** 旧界面传的年份，用来自动拼 exam_date */
  year?: number
}

export async function createPaper(input: CreatePaperInput): Promise<Paper> {
  const examDate =
    input.exam_date && /^\d{4}-\d{2}-\d{2}$/.test(input.exam_date)
      ? input.exam_date
      : input.year
        ? `${input.year}-01-01`
        : todayKey()
  const paper: Paper = {
    id: 0,
    student_id: input.student_id ?? ui.activeStudentId ?? null,
    student_name: input.student_name ?? state.students.find((s) => s.id === (input.student_id ?? ui.activeStudentId))?.name ?? '',
    title: input.title,
    kind: input.kind ?? 'other',
    subject: input.subject,
    grade: input.grade,
    exam_date: examDate,
    score: input.score,
    full_score: input.full_score,
    page_count: input.page_count,
    source_name: input.source_name,
    source_type: input.source_type,
    note: input.note,
    created_at: new Date().toISOString()
  }
  const id = await db.put('papers', withoutId(paper))
  paper.id = id
  await repositories.saveFile({ paper_id: id, name: input.source_name ?? `${input.title}.pdf`, data: input.file })
  state.papers.unshift(paper)
  return paper
}

export async function updatePaper(
  id: number,
  patch: Partial<Pick<Paper, 'title' | 'subject' | 'grade' | 'kind' | 'exam_date' | 'score' | 'full_score' | 'note' | 'student_id' | 'student_name'>>
): Promise<void> {
  const index = state.papers.findIndex((p) => p.id === id)
  if (index < 0) return
  const next: Paper = { ...state.papers[index], ...patch, id }
  state.papers[index] = next
  await db.put('papers', next)
  // 试卷元信息改了，同步已入库题目的快照（题目仍在，只是分类口径跟着变）
  if (patch.subject || patch.grade || patch.kind || patch.exam_date || patch.title || patch.student_name) {
    const related = state.questions.filter((q) => q.paper_id === id)
    for (const question of related) {
      const source: QuestionSource = {
        ...normalizeSource(question, state.papers),
        paper_title: next.title,
        subject: next.subject,
        grade: next.grade,
        exam_date: next.exam_date,
        kind: next.kind,
        student_name: next.student_name
      }
      await updateQuestion(question.id, { source })
    }
  }
}

/**
 * 删除试卷 —— 只断开来源，不删题目。
 *
 * 旧版会级联删除该试卷下的所有题目；错题本场景下这是数据灾难：
 * 学生做过的错题属于学生，不属于某张卷子，卷子只是「出处」。
 *
 * 这里先给每道题补全一份来源快照并置 paper_id = null，再删试卷与原始文件，
 * 题目、练习记录、统计全部保留，题库里显示为「独立错题」。
 */
export async function deletePaper(paperId: number): Promise<number> {
  const paper = state.papers.find((p) => p.id === paperId)
  const related = state.questions.filter((q) => q.paper_id === paperId)

  for (const question of related) {
    const base = normalizeSource(question, state.papers)
    const snapshot: QuestionSource = paper
      ? {
          ...sourceOfPaper(paper, base.channel, paper.student_name),
          // 快照保留试卷原信息，但弱引用断掉
          paper_id: null,
          paper_title: base.paper_title || paper.title,
          subject: base.subject || paper.subject,
          grade: base.grade || paper.grade,
          exam_date: base.exam_date || paper.exam_date,
          kind: base.kind || paper.kind,
          student_name: base.student_name || paper.student_name
        }
      : { ...base, paper_id: null }
    await updateQuestion(question.id, {
      paper_id: null,
      source: snapshot,
      student_id: question.student_id ?? paper?.student_id ?? null
    })
  }

  await db.remove('papers', paperId)
  await repositories.removeFile(paperId)
  state.papers = state.papers.filter((p) => p.id !== paperId)
  delete ui.cutPageByPaper[paperId]
  if (ui.activePaperId === paperId) ui.activePaperId = state.papers[0]?.id ?? null
  return related.length
}

export function paperQuestionCount(paperId: number): number {
  return state.questions.filter((q) => q.paper_id === paperId).length
}

/** 当前学员的试卷 */
export function papersOfStudent(studentId: number | null): Paper[] {
  if (studentId == null) return state.papers
  return state.papers.filter((p) => p.student_id === studentId)
}
