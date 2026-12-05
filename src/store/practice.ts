import { db } from '../db'
import type { Attempt, AttemptResult, PracticeSession, Question } from '../types'
import { nextReview, todayKey } from '../utils/practice'
import { state, ui } from './state'
import { cadenceOf, nextLessonDate } from './cadence'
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
}): Promise<PracticeSession> {
  const session: PracticeSession = {
    id: 0,
    student_id: input.studentId ?? ui.activeStudentId ?? null,
    title: input.title ?? `练习 ${todayKey()}`,
    mode: input.mode,
    question_ids: [...input.questionIds],
    status: 'ongoing',
    started_at: new Date().toISOString()
  }
  const id = await db.put('sessions', withoutId(session))
  session.id = id
  state.sessions.push(session)
  ui.practiceSessionId = id
  return session
}

export function currentSession(): PracticeSession | undefined {
  return ui.practiceSessionId == null ? undefined : state.sessions.find((s) => s.id === ui.practiceSessionId)
}

export function attemptsOfSession(sessionId: number): Attempt[] {
  return state.attempts.filter((a) => a.session_id === sessionId)
}

/**
 * 记录一次作答，并同步题目的掌握度 / 错次 / 复习排程。
 * 这是练习模块唯一的写入口，统计全部由 attempts 推导，避免两处口径打架。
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

  const outcome = nextReview(
    input.question.review,
    input.result,
    cadenceOf(),
    todayKey(),
    nextLessonDate(input.question.student_id)
  )
  await updateQuestion(input.question.id, {
    mastery: outcome.mastery,
    wrong_count: (input.question.wrong_count || 0) + outcome.wrong_delta,
    last_wrong_at: input.result === 'right' ? input.question.last_wrong_at : todayKey(),
    review: outcome.review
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
