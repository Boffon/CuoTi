import { addDays, normalizeCadence, todayKey, type ReviewCadence } from '../utils/practice'
import { state, ui } from './state'

/**
 * 当前复习节奏（上课周期 + 课次阶梯）。
 * 设置里没填或填错时回落到默认（7 天 / [1,2,4,8] 课次）。
 */
export function cadenceOf(): ReviewCadence {
  return normalizeCadence({
    lessonIntervalDays: state.settings.lessonIntervalDays,
    steps: state.settings.reviewLessonSteps
  })
}

/**
 * 下次上课日，作为「到期复查」的截止日：
 * 1. 学员档案里填了「下次上课日」→ 用它；已经过期则按上课周期自动往后滚，避免一个旧日期把队列永久压住
 * 2. 没填 → 按该学员最近一次练习/作答时间 + 一个周期推算，同样滚到不早于今天
 * 3. 连练习记录都没有 → 今天（保证新学员的题立刻可见，不会「消失」）
 */
export function nextLessonDate(studentId: number | null = ui.activeStudentId): string {
  const today = todayKey()
  const period = cadenceOf().lessonIntervalDays

  const rollFrom = (start: string): string => {
    let date = start
    let guard = 0
    while (date < today && guard < 400) {
      date = addDays(date, period)
      guard += 1
    }
    return date < today ? today : date
  }

  const student = studentId == null ? undefined : state.students.find((s) => s.id === studentId)
  const anchor = student?.next_lesson_at?.trim() ?? ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(anchor)) return rollFrom(anchor)

  const ofStudent = <T extends { student_id: number | null }>(rows: T[]) =>
    studentId == null ? rows : rows.filter((row) => row.student_id === studentId)

  const lastSession = ofStudent(state.sessions).reduce((latest, s) => (s.started_at > latest ? s.started_at : latest), '')
  const lastAttempt = ofStudent(state.attempts).reduce((latest, a) => (a.created_at > latest ? a.created_at : latest), '')
  const lastActive = [lastSession, lastAttempt].filter(Boolean).sort().pop()
  if (!lastActive) return today

  return rollFrom(addDays(lastActive.slice(0, 10), period))
}

/** 距离下次课还有几天（负数表示已过，但 nextLessonDate 已保证不早于今天） */
export function daysToNextLesson(studentId: number | null = ui.activeStudentId): number {
  const target = nextLessonDate(studentId)
  const today = todayKey()
  return Math.round((Date.parse(target) - Date.parse(today)) / 86400000)
}
