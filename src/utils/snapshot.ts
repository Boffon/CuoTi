import type { Paper, PaperKind, Question, QuestionSource } from '../types'

const CHANNEL_DEFAULT: QuestionSource['channel'] = 'manual'

export function emptySource(partial: Partial<QuestionSource> = {}): QuestionSource {
  return {
    paper_id: null,
    paper_title: '',
    subject: '',
    grade: '',
    exam_date: '',
    kind: 'other',
    student_name: '',
    channel: CHANNEL_DEFAULT,
    ...partial
  }
}

/** 录入时把试卷元信息「拷贝」成快照 —— 这是删试卷不丢分类的前提 */
export function sourceOfPaper(
  paper: Paper | null | undefined,
  channel: QuestionSource['channel'],
  studentName?: string
): QuestionSource {
  if (!paper) return emptySource({ channel })
  return {
    paper_id: paper.id,
    paper_title: paper.title,
    subject: paper.subject,
    grade: paper.grade,
    exam_date: paper.exam_date || paper.created_at.slice(0, 10),
    kind: paper.kind,
    student_name: studentName || paper.student_name || '',
    channel
  }
}

/** 兼容旧数据：缺 source 时按 paper 补一份 */
export function normalizeSource(question: Question, papers: Paper[]): QuestionSource {
  if (question.source && typeof question.source === 'object') {
    return emptySource(question.source)
  }
  const paper = question.paper_id != null ? papers.find((p) => p.id === question.paper_id) : undefined
  if (paper) return sourceOfPaper(paper, question.regions?.length ? 'cut' : 'quick')
  return emptySource({ channel: question.regions?.length ? 'cut' : 'quick' })
}

/**
 * 题目的「上下文」：优先用题目自带快照，缺失字段回退到仍存在的试卷。
 * 所有筛选、标签、导出都应走这里，而不是直接 paperOf()。
 */
export function contextOf(question: Question, papers: Paper[]): QuestionSource {
  const base = normalizeSource(question, papers)
  if (question.paper_id == null) return base
  const paper = papers.find((p) => p.id === question.paper_id)
  if (!paper) return base
  return {
    ...base,
    paper_title: base.paper_title || paper.title,
    subject: base.subject || paper.subject,
    grade: base.grade || paper.grade,
    exam_date: base.exam_date || paper.exam_date,
    kind: base.kind || paper.kind,
    student_name: base.student_name || paper.student_name
  }
}

/** 是否已与试卷脱钩（删卷后的独立错题） */
export function isDetached(question: Question): boolean {
  return question.paper_id == null
}
