import { MASTERY_META, type Attempt, type Mastery, type Paper, type PracticeSession, type Question } from '../types'
import { contextOf } from './snapshot'
import { sanitizeFileName } from './image'
import { todayKey } from './practice'
import { buildXlsx, type CellValue, type SheetSpec } from './xlsx'

/**
 * 学员学情 Excel：把一个学员（或全部学员）的错题与重做登记整理成 5 张表，
 * 方便在 Excel / WPS 里继续筛选、透视与分析。
 */
export interface StudentExcelInput {
  studentName: string
  gradeLabel: string
  scopeLabel: string
  /** 学员 + 时间范围过滤后的数据 */
  questions: Question[]
  attempts: Attempt[]
  sessions: PracticeSession[]
  papers: Paper[]
  /** 全量题目 / 试卷：用于在重做明细里反查已被范围过滤掉的题目摘要 */
  allQuestions: Question[]
  allPapers: Paper[]
  generatedAt: string
}

export interface StudentExcelResult {
  blob: Blob
  filename: string
}

function percentOf(part: number, total: number): number | null {
  return total ? part / total : null
}

/** 总览表用的百分比文本：无数据时显示「—」 */
function percentText(part: number, total: number): string {
  return total ? `${((part / total) * 100).toFixed(1)}%` : '—'
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** 题干摘要：压缩空白并截断，作为 Excel 里的可读标签 */
function snippet(text: string | undefined, max = 120): string {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!flat) return '（图片题 / 无文字）'
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function questionSummary(question: Question | undefined): string {
  if (!question) return '（题目已删除）'
  return snippet(question.text)
}

const RESULT_LABEL: Record<string, string> = {
  right: '做对',
  partial: '半懂',
  wrong: '做错'
}

const SESSION_STATUS_LABEL: Record<string, string> = {
  done: '已登记',
  ongoing: '待登记',
  abandoned: '已放弃'
}

interface KnowledgeAgg {
  name: string
  count: number
  unmastered: number
  half: number
  mastered: number
  wrongCount: number
  difficultySum: number
  attemptTotal: number
  attemptRight: number
}

export async function buildStudentExcel(input: StudentExcelInput): Promise<StudentExcelResult> {
  const { questions, attempts, sessions, papers, allQuestions, allPapers } = input

  /* ---------------- 重做记录聚合 ---------------- */
  const attemptsBySession = new Map<number, Attempt[]>()
  for (const attempt of attempts) {
    const list = attemptsBySession.get(attempt.session_id) ?? []
    list.push(attempt)
    attemptsBySession.set(attempt.session_id, list)
  }
  const sortedSessions = [...sessions].sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''))

  const sessionRows: CellValue[][] = []
  const attemptRows: CellValue[][] = []

  for (const session of sortedSessions) {
    const sessionAttempts = attemptsBySession.get(session.id) ?? []
    const right = sessionAttempts.filter((a) => a.result === 'right').length
    const partial = sessionAttempts.filter((a) => a.result === 'partial').length
    const wrong = sessionAttempts.filter((a) => a.result === 'wrong').length
    sessionRows.push([
      session.title || '（未命名）',
      (session.started_at ?? '').slice(0, 10),
      SESSION_STATUS_LABEL[session.status] ?? session.status,
      session.question_ids?.length ?? 0,
      sessionAttempts.length,
      right,
      partial,
      wrong,
      percentOf(right, sessionAttempts.length),
      session.teacher_comment ?? ''
    ])

    const orderedAttempts = [...sessionAttempts].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
    for (const attempt of orderedAttempts) {
      const question = allQuestions.find((q) => q.id === attempt.question_id)
      const ctx = question ? contextOf(question, allPapers) : null
      attemptRows.push([
        session.title || '（未命名）',
        (session.started_at ?? '').slice(0, 10),
        question ? `#${question.id}` : `#${attempt.question_id}（已删除）`,
        questionSummary(question),
        ctx?.subject ?? '',
        question?.knowledge?.join('、') ?? '',
        RESULT_LABEL[attempt.result] ?? attempt.result,
        attempt.duration_ms ? round(attempt.duration_ms / 1000, 1) : '',
        (attempt.created_at ?? '').replace('T', ' ').slice(0, 16)
      ])
    }
  }

  /* ---------------- 错题明细 ---------------- */
  const sortedQuestions = [...questions].sort(
    (a, b) =>
      (a.mastery ?? 0) - (b.mastery ?? 0) ||
      (b.wrong_count || 0) - (a.wrong_count || 0) ||
      (b.created_at ?? '').localeCompare(a.created_at ?? '')
  )

  const questionRows: CellValue[][] = sortedQuestions.map((question) => {
    const ctx = contextOf(question, papers)
    return [
      `#${question.id}`,
      ctx.student_name || input.studentName,
      ctx.subject || '',
      ctx.grade || '',
      question.question_type || '',
      question.difficulty ?? '',
      MASTERY_META[(question.mastery ?? 0) as Mastery]?.label ?? '未掌握',
      (question.error_tags ?? []).join('、'),
      (question.knowledge ?? []).join('、'),
      question.wrong_count || 0,
      question.last_wrong_at ?? '',
      ctx.paper_title || (question.paper_id == null ? '独立错题' : ''),
      (question.created_at ?? '').slice(0, 10),
      snippet(question.text)
    ]
  })

  /* ---------------- 知识点统计 ---------------- */
  const attemptByQuestion = new Map<number, { total: number; right: number }>()
  for (const attempt of attempts) {
    const agg = attemptByQuestion.get(attempt.question_id) ?? { total: 0, right: 0 }
    agg.total += 1
    if (attempt.result === 'right') agg.right += 1
    attemptByQuestion.set(attempt.question_id, agg)
  }

  const knowledgeMap = new Map<string, KnowledgeAgg>()
  for (const question of questions) {
    const tags = question.knowledge?.length ? question.knowledge : ['未分类']
    const agg = attemptByQuestion.get(question.id)
    for (const tag of tags) {
      const row =
        knowledgeMap.get(tag) ??
        ({
          name: tag,
          count: 0,
          unmastered: 0,
          half: 0,
          mastered: 0,
          wrongCount: 0,
          difficultySum: 0,
          attemptTotal: 0,
          attemptRight: 0
        } as KnowledgeAgg)
      row.count += 1
      if (question.mastery === 2) row.mastered += 1
      else if (question.mastery === 1) row.half += 1
      else row.unmastered += 1
      row.wrongCount += question.wrong_count || 0
      row.difficultySum += question.difficulty || 0
      if (agg) {
        row.attemptTotal += agg.total
        row.attemptRight += agg.right
      }
      knowledgeMap.set(tag, row)
    }
  }

  const knowledgeRows: CellValue[][] = [...knowledgeMap.values()]
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.mastered / Math.max(1, a.count) - b.mastered / Math.max(1, b.count) ||
        b.wrongCount - a.wrongCount
    )
    .map((row) => [
      row.name,
      row.count,
      row.unmastered,
      row.half,
      row.mastered,
      percentOf(row.mastered, row.count),
      row.wrongCount,
      row.count ? round(row.difficultySum / row.count, 1) : null,
      row.attemptTotal,
      row.attemptRight,
      percentOf(row.attemptRight, row.attemptTotal)
    ])

  /* ---------------- 学情总览 ---------------- */
  const total = questions.length
  const mastered = questions.filter((q) => q.mastery === 2).length
  const half = questions.filter((q) => q.mastery === 1).length
  const unmastered = total - mastered - half
  const pending = unmastered + half
  const repeated = questions.filter((q) => (q.wrong_count || 0) >= 2).length
  const avgWrong = total ? round(questions.reduce((sum, q) => sum + (q.wrong_count || 0), 0) / total, 2) : 0
  const exportSessions = sessions.filter((s) => s.mode === 'export')
  const checkedIn = exportSessions.filter((s) => s.status === 'done').length
  const rightAttempts = attempts.filter((a) => a.result === 'right').length

  const overviewRows: CellValue[][] = [
    ['学员', input.studentName],
    ['年级', input.gradeLabel || '未设置'],
    ['统计范围', input.scopeLabel || '全部时间'],
    ['导出时间', input.generatedAt],
    ['错题总数', total],
    ['未掌握', unmastered],
    ['半懂', half],
    ['已掌握', mastered],
    ['掌握率', percentText(mastered, total)],
    ['待攻克（未掌握 + 半懂）', pending],
    ['反复错题（做错 ≥ 2 次）', repeated],
    ['平均每题做错次数', avgWrong],
    ['导出重做单数', exportSessions.length],
    ['已登记重做单数', checkedIn],
    ['累计重做登记题次', attempts.length],
    ['重做登记掌握率', percentText(rightAttempts, attempts.length)]
  ]

  const sheets: SheetSpec[] = [
    {
      name: '学情总览',
      columns: [
        { header: '指标', width: 26 },
        { header: '数值', width: 28 }
      ],
      rows: overviewRows
    },
    {
      name: '知识点统计',
      columns: [
        { header: '知识点', width: 22 },
        { header: '错题数', width: 10 },
        { header: '未掌握', width: 10 },
        { header: '半懂', width: 10 },
        { header: '已掌握', width: 10 },
        { header: '掌握率', width: 12, format: 'percent' },
        { header: '累计做错次数', width: 14 },
        { header: '平均难度', width: 12 },
        { header: '重做次数', width: 12 },
        { header: '重做做对次数', width: 14 },
        { header: '重做正确率', width: 14, format: 'percent' }
      ],
      rows: knowledgeRows
    },
    {
      name: '错题明细',
      columns: [
        { header: '题目ID', width: 10 },
        { header: '学员', width: 10 },
        { header: '学科', width: 10 },
        { header: '年级', width: 12 },
        { header: '题型', width: 10 },
        { header: '难度', width: 8 },
        { header: '掌握度', width: 10 },
        { header: '错因', width: 18 },
        { header: '知识点', width: 22 },
        { header: '做错次数', width: 10 },
        { header: '最近做错日期', width: 14 },
        { header: '来源', width: 24 },
        { header: '录入日期', width: 14 },
        { header: '题干摘要', width: 56 }
      ],
      rows: questionRows
    },
    {
      name: '重做记录',
      columns: [
        { header: '重做单', width: 26 },
        { header: '日期', width: 12 },
        { header: '状态', width: 10 },
        { header: '题数', width: 8 },
        { header: '已登记', width: 10 },
        { header: '做对', width: 8 },
        { header: '半懂', width: 8 },
        { header: '做错', width: 8 },
        { header: '掌握率', width: 10, format: 'percent' },
        { header: '教师评语', width: 40 }
      ],
      rows: sessionRows
    },
    {
      name: '重做明细',
      columns: [
        { header: '重做单', width: 26 },
        { header: '日期', width: 12 },
        { header: '题目ID', width: 10 },
        { header: '题目摘要', width: 56 },
        { header: '学科', width: 10 },
        { header: '知识点', width: 22 },
        { header: '结果', width: 10 },
        { header: '耗时(秒)', width: 10 },
        { header: '登记时间', width: 18 }
      ],
      rows: attemptRows
    }
  ]

  const blob = await buildXlsx(sheets)
  const filename = `${sanitizeFileName(input.studentName || '学员')}-学情分析-${todayKey()}.xlsx`
  return { blob, filename }
}
