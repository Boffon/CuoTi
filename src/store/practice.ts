import { db } from '../db'
import type { Attempt, AttemptResult, Mastery, PracticeSession, Question } from '../types'
import { todayKey } from '../utils/practice'
import { state, ui } from './state'
import { updateQuestion } from './questions'

function withoutId<T extends { id: number }>(value: T): Omit<T, 'id'> {
  const { id: _ignored, ...rest } = value
  return rest
}

/**
 * 写库前转纯 JSON。
 * state.sessions 里的对象是 Vue 响应式代理，嵌套的 question_ids 也是代理数组，
 * 浏览器后端（IndexedDB）直接 put 会抛 DataCloneError；桌面端虽然能序列化，
 * 但统一转一次更稳，也避免把代理引用带进数据库。
 */
function plainOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export async function startSession(input: {
  mode: PracticeSession['mode']
  questionIds: number[]
  title?: string
  studentId?: number | null
  note?: string
}): Promise<PracticeSession> {
  const session: PracticeSession = {
    id: 0,
    student_id: input.studentId ?? ui.activeStudentId ?? null,
    title: input.title ?? `重做单 ${todayKey()}`,
    mode: input.mode,
    question_ids: [...input.questionIds],
    status: 'ongoing',
    started_at: new Date().toISOString(),
    note: input.note
  }
  const id = await db.put('sessions', withoutId(session))
  session.id = id
  state.sessions.unshift(session)
  return session
}

/** 导出错题卷后自动生成一条「重做单」，方便学生线下做完后按纸质题号快速登记掌握度 */
export async function createExportRecord(input: {
  questionIds: number[]
  title: string
  studentId?: number | null
  format?: string
}): Promise<PracticeSession> {
  const studentId = input.studentId !== undefined ? input.studentId : ui.activeStudentId ?? null
  return startSession({
    mode: 'export',
    questionIds: input.questionIds,
    title: input.title.trim() || `错题重做单 ${todayKey()}`,
    studentId,
    note: input.format ? `格式：${input.format.toUpperCase()}` : undefined
  })
}

export interface CheckinItem {
  questionId: number
  mastery: Mastery
  errorTags?: string[]
}

function masteryToResult(mastery: Mastery): AttemptResult {
  if (mastery === 2) return 'right'
  if (mastery === 1) return 'partial'
  return 'wrong'
}

export function resultToMastery(result: AttemptResult): Mastery {
  if (result === 'right') return 2
  if (result === 'partial') return 1
  return 0
}

/**
 * 提交重做单的掌握情况登记（支持首次登记与后续修改）：
 * - 写入/覆盖本次重做单的登记明细（attempts）
 * - 同步更新每道题的三档掌握度、错因、攻克日期与累计做错次数（修改旧登记时按差值修正，避免重复加错次）
 * - 标记重做单为「已登记」
 */
export async function submitExportCheckin(
  sessionId: number,
  items: CheckinItem[],
  teacherComment?: string
): Promise<PracticeSession | null> {
  const index = state.sessions.findIndex((s) => s.id === sessionId)
  if (index < 0) return null

  const session = state.sessions[index]
  const previousAttempts = attemptsOfSession(sessionId)
  const previousByQuestion = new Map(previousAttempts.map((a) => [a.question_id, a]))
  const wasCheckedIn = session.status === 'done' || previousAttempts.length > 0

  // 清除旧的登记明细再重写入，保证重复修改时记录干净唯一
  for (const old of previousAttempts) {
    await db.remove('attempts', old.id)
  }
  state.attempts = state.attempts.filter((a) => a.session_id !== sessionId)

  const nowIso = new Date().toISOString()
  const today = todayKey()
  let masteredCount = 0

  for (const item of items) {
    const question = state.questions.find((q) => q.id === item.questionId)
    if (!question) continue
    const nextResult = masteryToResult(item.mastery)
    if (nextResult === 'right') masteredCount += 1

    const attempt: Attempt = {
      id: 0,
      session_id: sessionId,
      question_id: question.id,
      student_id: question.student_id ?? session.student_id ?? null,
      result: nextResult,
      duration_ms: 0,
      created_at: nowIso
    }
    const attemptId = await db.put('attempts', withoutId(attempt))
    attempt.id = attemptId
    state.attempts.push(attempt)

    const prev = previousByQuestion.get(question.id)
    let wrongDelta = 0
    if (!wasCheckedIn || !prev) {
      if (nextResult !== 'right') wrongDelta = 1
    } else {
      const prevWrong = prev.result !== 'right'
      const nextWrong = nextResult !== 'right'
      if (!prevWrong && nextWrong) wrongDelta = 1
      else if (prevWrong && !nextWrong) wrongDelta = -1
    }

    const patch: Partial<Question> = {
      mastery: item.mastery,
      review: undefined,
      wrong_count: Math.max(1, (question.wrong_count || 1) + wrongDelta),
      mastered_at: item.mastery === 2 ? question.mastered_at || today : undefined
    }
    if (nextResult !== 'right') {
      patch.last_wrong_at = today
    }
    if (item.errorTags !== undefined) {
      patch.error_tags = [...item.errorTags]
    }
    await updateQuestion(question.id, patch)
  }

  const next: PracticeSession = {
    ...session,
    status: 'done',
    finished_at: nowIso,
    right_count: masteredCount,
    ...(teacherComment !== undefined ? { teacher_comment: teacherComment.trim() || undefined } : {})
  }
  state.sessions[index] = next
  await db.put('sessions', plainOf(next))
  return next
}

/** 更新重做单的教师评语或 AI 分析结果 */
export async function updateSessionFeedback(
  sessionId: number,
  patch: { teacher_comment?: string; ai_analysis?: string }
): Promise<PracticeSession | null> {
  const index = state.sessions.findIndex((s) => s.id === sessionId)
  if (index < 0) return null
  const current = state.sessions[index]
  const next: PracticeSession = {
    ...current,
    ...(patch.teacher_comment !== undefined ? { teacher_comment: patch.teacher_comment.trim() || undefined } : {}),
    ...(patch.ai_analysis !== undefined ? { ai_analysis: patch.ai_analysis.trim() || undefined } : {})
  }
  state.sessions[index] = next
  await db.put('sessions', plainOf(next))
  return next
}

export function currentSession(): PracticeSession | undefined {
  return ui.practiceSessionId == null ? undefined : state.sessions.find((s) => s.id === ui.practiceSessionId)
}

export function attemptsOfSession(sessionId: number): Attempt[] {
  return state.attempts.filter((a) => a.session_id === sessionId)
}

/**
 * 记录单条登记结果（保留接口兼容旧调用，已移除复习排程写入）
 */
export async function recordAttempt(input: {
  sessionId: number
  question: Question
  result: AttemptResult
  durationMs: number
  answerText?: string
}): Promise<Attempt> {
  const attempt: Attempt = {
    id: 0,
    session_id: input.sessionId,
    question_id: input.question.id,
    student_id: input.question.student_id ?? ui.activeStudentId ?? null,
    result: input.result,
    duration_ms: Math.max(0, Math.round(input.durationMs)),
    answer_text: input.answerText,
    created_at: new Date().toISOString()
  }
  const id = await db.put('attempts', withoutId(attempt))
  attempt.id = id
  state.attempts.push(attempt)

  const mastery = resultToMastery(input.result)
  const today = todayKey()
  await updateQuestion(input.question.id, {
    mastery,
    wrong_count: (input.question.wrong_count || 0) + (input.result === 'right' ? 0 : 1),
    last_wrong_at: input.result === 'right' ? input.question.last_wrong_at : today,
    mastered_at: mastery === 2 ? input.question.mastered_at || today : undefined,
    review: undefined
  })
  return attempt
}

export async function finishSession(sessionId: number): Promise<void> {
  const index = state.sessions.findIndex((s) => s.id === sessionId)
  if (index < 0) return
  const attempts = attemptsOfSession(sessionId)
  const next: PracticeSession = {
    ...state.sessions[index],
    status: 'done',
    finished_at: new Date().toISOString(),
    right_count: attempts.filter((a) => a.result === 'right').length
  }
  state.sessions[index] = next
  await db.put('sessions', plainOf(next))
  if (ui.practiceSessionId === sessionId) ui.practiceSessionId = null
}

export async function abandonSession(sessionId: number): Promise<void> {
  const index = state.sessions.findIndex((s) => s.id === sessionId)
  if (index < 0) return
  const next: PracticeSession = { ...state.sessions[index], status: 'abandoned', finished_at: new Date().toISOString() }
  state.sessions[index] = next
  await db.put('sessions', plainOf(next))
  if (ui.practiceSessionId === sessionId) ui.practiceSessionId = null
}

export async function deleteSession(sessionId: number): Promise<void> {
  const related = state.attempts.filter((a) => a.session_id === sessionId)
  for (const attempt of related) await db.remove('attempts', attempt.id)
  state.attempts = state.attempts.filter((a) => a.session_id !== sessionId)
  await db.remove('sessions', sessionId)
  state.sessions = state.sessions.filter((s) => s.id !== sessionId)
  if (ui.practiceSessionId === sessionId) ui.practiceSessionId = null
}
