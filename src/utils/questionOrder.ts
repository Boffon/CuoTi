import { DEFAULT_EXPORT_TYPE_ORDER, QUESTION_TYPES, type Question } from '../types'

/** 导出顺序：自定义（录入/拖拽）、题目 ID、题型、随机 */
export type QuestionOrderMode = 'custom' | 'id' | 'type' | 'random'

export interface OrderableQuestion extends Pick<Question, 'id' | 'question_type'> {}

/**
 * 规整「默认导出题型顺序」：去空、去重、丢掉非题型值，
 * 缺失的已知题型按 DEFAULT_EXPORT_TYPE_ORDER 补回末尾。
 * 保证任何输入（旧数据 / 缺项 / 脏数据）都得到覆盖全部题型的稳定顺序。
 */
export function normalizeExportTypeOrder(order?: readonly string[] | null): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(order) ? order : []) {
    const type = typeof raw === 'string' ? raw.trim() : ''
    if (!type || seen.has(type) || !QUESTION_TYPES.includes(type)) continue
    seen.add(type)
    result.push(type)
  }
  for (const type of DEFAULT_EXPORT_TYPE_ORDER) {
    if (seen.has(type)) continue
    seen.add(type)
    result.push(type)
  }
  return result
}

/**
 * 计算界面与导出共用的最终题目顺序。
 *
 * - custom：严格保持传入顺序；
 * - id：按数值 ID 升序；
 * - type：按题型顺序（默认为「单选 → 多选 → 填空 → 实验 → 计算 → …」，
 *   可传入用户在设置里保存的默认导出题型顺序）分组，同题型内保持传入顺序；未知题型排在最后；
 * - random：按 randomIds 的排列输出，已移除的 id 自动忽略，新增/漏掉的题追加到末尾。
 *
 * 所有分支都返回新数组，不修改题库或选择集。
 */
export function orderQuestions<T extends OrderableQuestion>(
  questions: T[],
  mode: QuestionOrderMode,
  randomIds: number[] = [],
  typeOrder: readonly string[] = DEFAULT_EXPORT_TYPE_ORDER
): T[] {
  if (mode === 'custom') return [...questions]

  if (mode === 'random') {
    const remaining = new Map(questions.map((question) => [question.id, question]))
    const result: T[] = []
    for (const id of randomIds) {
      const question = remaining.get(id)
      if (!question) continue
      result.push(question)
      remaining.delete(id)
    }
    for (const question of questions) {
      if (remaining.has(question.id)) result.push(question)
    }
    return result
  }

  const typeRank = new Map(normalizeExportTypeOrder(typeOrder).map((type, index) => [type, index]))
  const unknownRank = typeRank.size
  const decorated = questions.map((question, index) => ({ question, index }))
  decorated.sort((a, b) => {
    if (mode === 'id') return a.question.id - b.question.id || a.index - b.index

    const aRank = typeRank.get(a.question.question_type) ?? unknownRank
    const bRank = typeRank.get(b.question.question_type) ?? unknownRank
    if (aRank !== bRank) return aRank - bRank
    // 同为未知题型时按名称排列，保证结果稳定；已知同题型保持原顺序
    if (aRank === unknownRank) {
      const byName = a.question.question_type.localeCompare(b.question.question_type, 'zh-CN')
      if (byName) return byName
    }
    return a.index - b.index
  })
  return decorated.map((item) => item.question)
}

/** 题库列表排序：默认最新优先 */
export type BankSortMode = 'new' | 'order' | 'difficulty'

/**
 * 错题本列表排序。
 *
 * - new：按录入时间倒序（created_at 最新在前），同一毫秒按 id 倒序，保证新题稳定排在最前；
 * - order：按录入顺序正序（旧→新），仅在用户主动切换时使用；
 * - difficulty：难度从高到低，同难度按录入顺序，再按 id 兜底。
 *
 * 只返回新数组，不修改原列表；排序仅影响界面展示，不改动 question.order。
 */
export function sortBankQuestions<T extends Pick<Question, 'id' | 'created_at' | 'difficulty' | 'order'>>(
  questions: T[],
  mode: BankSortMode
): T[] {
  const list = [...questions]
  if (mode === 'new') {
    list.sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || b.id - a.id)
    return list
  }
  if (mode === 'difficulty') {
    list.sort((a, b) => b.difficulty - a.difficulty || a.order - b.order || a.id - b.id)
    return list
  }
  list.sort((a, b) => a.order - b.order || a.id - b.id)
  return list
}

/** Fisher–Yates；可注入随机源，便于测试与复现 */
export function shuffledIds(ids: number[], random: () => number = Math.random): number[] {
  const result = [...ids]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1))
    ;[result[index], result[target]] = [result[target], result[index]]
  }
  return result
}
