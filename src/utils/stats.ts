import type { Attempt, Paper, PracticeSession, Question, StatsRange } from '../types'
import { addDays, dateKey, daysBetween, todayKey } from './practice'

export interface Overview {
  total: number
  /** 待攻克（未掌握 + 半懂） */
  pending: number
  /** 兼容保留字段，数值与 pending 一致 */
  due: number
  mastered: number
  half: number
  unmastered: number
  /** 反复错题（累计做错 >= 2 次） */
  repeated: number
  /** 近 7 天新增错题 */
  newThisWeek: number
  /** 近 7 天转为已掌握的题数（去重） */
  fixedThisWeek: number
  paperCount: number
  /** 导出重做单总数 */
  exportCount: number
  /** 已完成登记的重做单数 */
  sessionCount: number
  attemptTotal: number
  /** 整体登记掌握率 0~1（兼容字段） */
  accuracy: number
  /** 平均每题做错次数 */
  avgWrong: number
}

function withinDays(iso: string | undefined, days: number, today = todayKey()): boolean {
  if (!iso) return false
  const key = iso.slice(0, 10)
  const diff = daysBetween(key, today)
  return diff >= 0 && diff < days
}

export function overview(
  questions: Question[],
  attempts: Attempt[],
  papers: Paper[],
  sessions: PracticeSession[],
  today = todayKey()
): Overview {
  const total = questions.length
  const mastered = questions.filter((q) => q.mastery === 2).length
  const half = questions.filter((q) => q.mastery === 1).length
  const unmastered = total - mastered - half
  const pending = unmastered + half
  const repeated = questions.filter((q) => (q.wrong_count || 0) >= 2).length
  const newThisWeek = questions.filter((q) => withinDays(q.created_at, 7, today)).length
  const fixedIds = new Set<number>()
  for (const q of questions) {
    if (q.mastery === 2 && withinDays(q.mastered_at, 7, today)) fixedIds.add(q.id)
  }
  for (const a of attempts) {
    if (a.result === 'right' && withinDays(a.created_at, 7, today)) fixedIds.add(a.question_id)
  }
  const right = attempts.filter((a) => a.result === 'right').length
  const exportSessions = sessions.filter((s) => s.mode === 'export')
  return {
    total,
    pending,
    due: pending,
    mastered,
    half,
    unmastered,
    repeated,
    newThisWeek,
    fixedThisWeek: fixedIds.size,
    paperCount: papers.length,
    exportCount: exportSessions.length,
    sessionCount: exportSessions.filter((s) => s.status === 'done').length,
    attemptTotal: attempts.length,
    accuracy: attempts.length ? right / attempts.length : 0,
    avgWrong: total ? questions.reduce((sum, q) => sum + (q.wrong_count || 0), 0) / total : 0
  }
}

export interface KnowledgeRow {
  name: string
  count: number
  pending: number
  mastered: number
  /** 掌握率 0~1 */
  masteryRate: number
  /** 该知识点下题目的累计做错次数 */
  wrongCount: number
  /** 兼容保留：该知识点相关登记的掌握比例 */
  accuracy: number
}

/** 知识点维度：按错题数与待攻克情况聚合 */
export function byKnowledge(questions: Question[], attempts: Attempt[]): KnowledgeRow[] {
  const attemptByQuestion = new Map<number, { total: number; right: number }>()
  for (const attempt of attempts) {
    const row = attemptByQuestion.get(attempt.question_id) ?? { total: 0, right: 0 }
    row.total += 1
    if (attempt.result === 'right') row.right += 1
    attemptByQuestion.set(attempt.question_id, row)
  }

  const rows = new Map<string, KnowledgeRow & { attemptTotal: number; attemptRight: number }>()
  for (const question of questions) {
    const tags = question.knowledge.length ? question.knowledge : ['未分类']
    const stats = attemptByQuestion.get(question.id)
    for (const tag of tags) {
      const row =
        rows.get(tag) ??
        {
          name: tag,
          count: 0,
          pending: 0,
          mastered: 0,
          masteryRate: 0,
          wrongCount: 0,
          accuracy: 0,
          attemptTotal: 0,
          attemptRight: 0
        }
      row.count += 1
      if (question.mastery === 2) row.mastered += 1
      else row.pending += 1
      row.wrongCount += question.wrong_count || 0
      if (stats) {
        row.attemptTotal += stats.total
        row.attemptRight += stats.right
      }
      rows.set(tag, row)
    }
  }

  return [...rows.values()]
    .map((row) => ({
      name: row.name,
      count: row.count,
      pending: row.pending,
      mastered: row.mastered,
      masteryRate: row.count ? row.mastered / row.count : 0,
      wrongCount: row.wrongCount,
      accuracy: row.attemptTotal ? row.attemptRight / row.attemptTotal : 0
    }))
    .sort((a, b) => b.pending - a.pending || b.count - a.count || b.wrongCount - a.wrongCount)
}

export interface TagRow {
  tag: string
  count: number
  ratio: number
}

export function byErrorTag(questions: Question[]): TagRow[] {
  const counter = new Map<string, number>()
  for (const question of questions) {
    for (const tag of question.error_tags ?? []) counter.set(tag, (counter.get(tag) ?? 0) + 1)
  }
  const total = questions.length || 1
  return [...counter.entries()]
    .map(([tag, count]) => ({ tag, count, ratio: count / total }))
    .sort((a, b) => b.count - a.count)
}

export interface Bucket {
  label: string
  /** 该区间新增错题 */
  added: number
  /** 该区间攻克（转为已掌握）的题数 */
  mastered: number
  /** 兼容保留字段：该区间登记记录数 */
  attempts: number
  /** 兼容保留字段 */
  accuracy: number
}

/** 近 weeks 周趋势（按 7 天切片，最右为近 7 天）：新增错题 vs 攻克掌握 */
export function weeklyTrend(questions: Question[], attempts: Attempt[], weeks = 8, today = todayKey()): Bucket[] {
  const buckets: Bucket[] = []
  const masteredSets: Set<number>[] = []
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const end = addDays(today, -7 * i)
    const start = addDays(end, -6)
    buckets.push({ label: `${start.slice(5)}`, added: 0, mastered: 0, attempts: 0, accuracy: 0 })
    masteredSets.push(new Set())
  }
  const indexOf = (date: string | undefined) => {
    if (!date) return -1
    const diff = daysBetween(date.slice(0, 10), today)
    if (diff < 0) return -1
    const index = weeks - 1 - Math.floor(diff / 7)
    return index >= 0 && index < weeks ? index : -1
  }
  const rightCount = new Array(weeks).fill(0)
  for (const question of questions) {
    const addedIdx = indexOf(question.created_at)
    if (addedIdx >= 0) buckets[addedIdx].added += 1
    if (question.mastery === 2 && question.mastered_at) {
      const mIdx = indexOf(question.mastered_at)
      if (mIdx >= 0) masteredSets[mIdx].add(question.id)
    }
  }
  for (const attempt of attempts) {
    const index = indexOf(attempt.created_at)
    if (index < 0) continue
    buckets[index].attempts += 1
    if (attempt.result === 'right') {
      rightCount[index] += 1
      masteredSets[index].add(attempt.question_id)
    }
  }
  buckets.forEach((bucket, index) => {
    bucket.mastered = masteredSets[index].size
    bucket.accuracy = bucket.attempts ? rightCount[index] / bucket.attempts : 0
  })
  return buckets
}

export interface StudentRow {
  studentId: number | null
  name: string
  total: number
  pending: number
  unmastered: number
  half: number
  /** 兼容保留字段 */
  due: number
  mastered: number
  accuracy: number
}

export function byStudent(questions: Question[], attempts: Attempt[]): StudentRow[] {
  const rows = new Map<number | null, StudentRow>()
  const touch = (id: number | null, name: string) => {
    const row =
      rows.get(id) ??
      {
        studentId: id,
        name: name || '未指定学员',
        total: 0,
        pending: 0,
        unmastered: 0,
        half: 0,
        due: 0,
        mastered: 0,
        accuracy: 0
      }
    rows.set(id, row)
    return row
  }
  for (const question of questions) {
    const row = touch(question.student_id, question.source?.student_name ?? '')
    row.total += 1
    if (question.mastery === 2) {
      row.mastered += 1
    } else {
      row.pending += 1
      row.due += 1
      if (question.mastery === 1) row.half += 1
      else row.unmastered += 1
    }
  }
  const attemptAgg = new Map<number | null, { total: number; right: number }>()
  for (const attempt of attempts) {
    const agg = attemptAgg.get(attempt.student_id) ?? { total: 0, right: 0 }
    agg.total += 1
    if (attempt.result === 'right') agg.right += 1
    attemptAgg.set(attempt.student_id, agg)
  }
  for (const [id, agg] of attemptAgg) {
    const row = rows.get(id)
    if (row) row.accuracy = agg.total ? agg.right / agg.total : 0
  }
  return [...rows.values()].sort((a, b) => b.pending - a.pending || b.total - a.total)
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function weekStartKey(today = todayKey()): string {
  const date = new Date(today)
  const day = date.getDay() || 7
  date.setDate(date.getDate() - (day - 1))
  return dateKey(date)
}

/* ------------------------------------------------------------------ *
 * 统计时间范围：所有统计与分析模块共用同一套口径
 * ------------------------------------------------------------------ */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 清洗范围：去掉非法日期、自动纠正起止颠倒；两端都空则返回 null（= 全部时间） */
export function normalizeRange(range: StatsRange | null | undefined): StatsRange | null {
  if (!range) return null
  let from = DATE_RE.test(range.from ?? '') ? range.from : ''
  let to = DATE_RE.test(range.to ?? '') ? range.to : ''
  if (from && to && from > to) [from, to] = [to, from]
  if (!from && !to) return null
  return { from, to }
}

/** 是否设置了有效范围（未设置即「全部时间」） */
export function isRangeActive(range: StatsRange | null | undefined): boolean {
  return normalizeRange(range) != null
}

/** 某个时间点是否落在范围内；未设置范围时恒为 true */
export function dateInRange(iso: string | undefined | null, range: StatsRange | null | undefined): boolean {
  const normalized = normalizeRange(range)
  if (!normalized) return true
  if (!iso) return false
  const key = iso.slice(0, 10)
  if (normalized.from && key < normalized.from) return false
  if (normalized.to && key > normalized.to) return false
  return true
}

/** 范围内天数（含首尾）；未设置或只设一端时返回 0 表示「不限」 */
export function rangeDays(range: StatsRange | null | undefined): number {
  const normalized = normalizeRange(range)
  if (!normalized?.from || !normalized.to) return 0
  return daysBetween(normalized.from, normalized.to) + 1
}

/** 给界面与报告用的范围描述 */
export function rangeLabel(range: StatsRange | null | undefined): string {
  const normalized = normalizeRange(range)
  if (!normalized) return '全部时间'
  if (normalized.from && normalized.to) return `${normalized.from} ~ ${normalized.to}`
  if (normalized.from) return `${normalized.from} 起`
  return `截至 ${normalized.to}`
}

export interface ScopedStats {
  questions: Question[]
  attempts: Attempt[]
  sessions: PracticeSession[]
  papers: Paper[]
}

/**
 * 按范围过滤统计数据。
 * - 错题按 created_at（录入时间）
 * - 作答按 created_at、练习按 started_at
 * - 待复习（due）不参与过滤：它是「当前待办」，与历史区间无关
 */
export function scopeByRange(
  data: { questions: Question[]; attempts: Attempt[]; sessions: PracticeSession[]; papers: Paper[] },
  range: StatsRange | null | undefined
): ScopedStats {
  if (!isRangeActive(range)) return data
  return {
    // 错题按录入时间；作答/练习按发生时间。两套口径各自独立，不互相牵连
    questions: data.questions.filter((q) => dateInRange(q.created_at, range)),
    attempts: data.attempts.filter((a) => dateInRange(a.created_at, range)),
    sessions: data.sessions.filter((s) => dateInRange(s.started_at, range)),
    papers: data.papers.filter((p) => dateInRange(p.created_at, range))
  }
}
