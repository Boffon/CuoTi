import {
  DEFAULT_LESSON_INTERVAL_DAYS,
  DEFAULT_REVIEW_LESSON_STEPS,
  type AttemptResult,
  type Mastery,
  type Question,
  type ReviewPlan
} from '../types'

/** 复习节奏：上课周期（天）× 复查阶梯（课次） */
export interface ReviewCadence {
  /** 上课周期，一对一每周一次 = 7 */
  lessonIntervalDays: number
  /** 第几次课复查，例如 [1,2,4,8] */
  steps: number[]
}

export const DEFAULT_CADENCE: ReviewCadence = {
  lessonIntervalDays: DEFAULT_LESSON_INTERVAL_DAYS,
  steps: DEFAULT_REVIEW_LESSON_STEPS
}

/** 兜底：配置非法时回落到默认节奏 */
export function normalizeCadence(cadence?: Partial<ReviewCadence>): ReviewCadence {
  const period = Number(cadence?.lessonIntervalDays)
  const steps = (cadence?.steps ?? []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
  return {
    lessonIntervalDays: Number.isFinite(period) && period > 0 ? Math.round(period) : DEFAULT_LESSON_INTERVAL_DAYS,
    steps: steps.length ? Array.from(new Set(steps)).sort((a, b) => a - b) : DEFAULT_REVIEW_LESSON_STEPS
  }
}

/** 从「下次上课日」起算第 nth 次课是哪天 */
function lessonDate(anchor: string, cadence: ReviewCadence, nth: number): string {
  return addDays(anchor, Math.max(0, Math.round(nth) - 1) * cadence.lessonIntervalDays)
}

/** 本地日期键 YYYY-MM-DD（避免 toISOString 的 UTC 偏移把「今天」算成昨天） */
export function dateKey(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map((part) => Number(part))
  return new Date(y || 1970, (m || 1) - 1, d || 1)
}

export function addDays(key: string, days: number): string {
  const date = parseDateKey(key)
  date.setDate(date.getDate() + days)
  return dateKey(date)
}

/** b - a，按自然日计算 */
export function daysBetween(a: string, b: string): number {
  const ms = parseDateKey(b).getTime() - parseDateKey(a).getTime()
  return Math.round(ms / 86400000)
}

export function todayKey(): string {
  return dateKey()
}

/**
 * 是否到期需要复查。
 * deadline 默认今天，实际调用应传「下次上课日」——周课场景下按天判断会天天逾期。
 * 只要还有 review 计划就算（已掌握但仍在阶梯上的题也要复查），结案后 review 为空。
 */
export function isDue(question: Question, deadline = todayKey()): boolean {
  if (!question.review) return false
  return question.review.next_at <= deadline
}

export function dueQuestions(questions: Question[], deadline = todayKey()): Question[] {
  return questions
    .filter((q) => isDue(q, deadline))
    .sort((a, b) => (a.review!.next_at || '').localeCompare(b.review!.next_at || ''))
}

export interface ReviewOutcome {
  mastery: Mastery
  wrong_delta: number
  /** 为空表示结案：这题走完复查阶梯或老师手动判定已掌握，不再进复习队列 */
  review?: ReviewPlan
}

/**
 * 按「课次」推进复查：
 * - 答错 / 半对 → 回到起点，排到下次课
 * - 答对 → 掌握度直接记「已掌握」，并按阶梯排到第 1/2/4/8 次课后再复查
 * - 阶梯走完再答对 → 结案（不再排程）
 */
export function nextReview(
  previous: ReviewPlan | undefined,
  result: AttemptResult,
  cadence: ReviewCadence = DEFAULT_CADENCE,
  today = todayKey(),
  /** 下次上课日；不传则按「今天 + 一个上课周期」兜底 */
  lessonAnchor?: string
): ReviewOutcome {
  const rhythm = normalizeCadence(cadence)
  const anchor = lessonAnchor || addDays(today, rhythm.lessonIntervalDays)
  const plan = previous ?? { stage: 0, interval_days: rhythm.lessonIntervalDays, next_at: anchor, reviewed_times: 0 }

  const schedule = (stage: number, nth: number, mastery: Mastery, wrongDelta: number): ReviewOutcome => {
    const nextAt = lessonDate(anchor, rhythm, nth)
    return {
      mastery,
      wrong_delta: wrongDelta,
      review: {
        stage,
        interval_days: Math.max(1, daysBetween(today, nextAt)),
        next_at: nextAt,
        last_at: today,
        reviewed_times: plan.reviewed_times + 1
      }
    }
  }

  if (result !== 'right') {
    return schedule(0, rhythm.steps[0], result === 'partial' ? 1 : 0, 1)
  }

  const stage = plan.stage + 1
  // 第 steps.length 次之后仍答对 → 复查走完，结案
  if (stage > rhythm.steps.length) {
    return { mastery: 2, wrong_delta: 0, review: undefined }
  }

  return schedule(stage, rhythm.steps[stage - 1], 2, 0)
}

/** 手动改掌握度时同步排程：标为已掌握即结案，半懂/未掌握则排到下次课 */
export function reviewForMastery(
  mastery: Mastery,
  cadence: ReviewCadence = DEFAULT_CADENCE,
  today = todayKey(),
  lessonAnchor?: string
): ReviewPlan | undefined {
  if (mastery === 2) return undefined
  const rhythm = normalizeCadence(cadence)
  const anchor = lessonAnchor || addDays(today, rhythm.lessonIntervalDays)
  const nextAt = lessonDate(anchor, rhythm, rhythm.steps[0])
  return {
    stage: 0,
    interval_days: Math.max(1, daysBetween(today, nextAt)),
    next_at: nextAt,
    reviewed_times: 0
  }
}

/** Fisher–Yates，组卷时打散顺序 */
export function shuffle<T>(list: T[]): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export interface PlanOptions {
  count: number
  /** 优先挑重点标记与做错次数多的题 */
  preferStarred?: boolean
  /** 保证同一知识点不超过 n 题，避免一张卷全是同一个考点 */
  capPerKnowledge?: number
}

/** 从候选池里组一份练习 */
export function buildPlan(pool: Question[], options: PlanOptions): Question[] {
  const { count, preferStarred = true, capPerKnowledge = 3 } = options
  const sorted = [...pool].sort((a, b) => {
    if (preferStarred && !!b.starred !== !!a.starred) return b.starred ? 1 : -1
    if (b.wrong_count !== a.wrong_count) return b.wrong_count - a.wrong_count
    return b.created_at.localeCompare(a.created_at)
  })
  const picked: Question[] = []
  const perKnowledge = new Map<string, number>()
  for (const question of sorted) {
    if (picked.length >= count) break
    const tags = question.knowledge.length ? question.knowledge : ['未分类']
    if (tags.every((tag) => (perKnowledge.get(tag) ?? 0) >= capPerKnowledge)) continue
    picked.push(question)
    for (const tag of tags) perKnowledge.set(tag, (perKnowledge.get(tag) ?? 0) + 1)
  }
  // 池子不足时补满（忽略知识点上限）
  if (picked.length < count) {
    for (const question of sorted) {
      if (picked.length >= count) break
      if (!picked.includes(question)) picked.push(question)
    }
  }
  return shuffle(picked).slice(0, count)
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return m ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`
}
