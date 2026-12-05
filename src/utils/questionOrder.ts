import { QUESTION_TYPES, type Question } from '../types'

/** 导出顺序：自定义（录入/拖拽）、题目 ID、题型、随机 */
export type QuestionOrderMode = 'custom' | 'id' | 'type' | 'random'

export interface OrderableQuestion extends Pick<Question, 'id' | 'question_type'> {}

const TYPE_RANK = new Map(QUESTION_TYPES.map((type, index) => [type, index]))

/**
 * 计算界面与导出共用的最终题目顺序。
 *
 * - custom：严格保持传入顺序；
 * - id：按数值 ID 升序；
 * - type：按 QUESTION_TYPES 的顺序分组，同题型内保持传入顺序；未知题型排在最后；
 * - random：按 randomIds 的排列输出，已移除的 id 自动忽略，新增/漏掉的题追加到末尾。
 *
 * 所有分支都返回新数组，不修改题库或选择集。
 */
export function orderQuestions<T extends OrderableQuestion>(
  questions: T[],
  mode: QuestionOrderMode,
  randomIds: number[] = []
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

  const decorated = questions.map((question, index) => ({ question, index }))
  decorated.sort((a, b) => {
    if (mode === 'id') return a.question.id - b.question.id || a.index - b.index

    const aRank = TYPE_RANK.get(a.question.question_type) ?? QUESTION_TYPES.length
    const bRank = TYPE_RANK.get(b.question.question_type) ?? QUESTION_TYPES.length
    if (aRank !== bRank) return aRank - bRank
    // 同为未知题型时按名称排列，保证结果稳定；已知同题型保持原顺序
    if (aRank === QUESTION_TYPES.length) {
      const byName = a.question.question_type.localeCompare(b.question.question_type, 'zh-CN')
      if (byName) return byName
    }
    return a.index - b.index
  })
  return decorated.map((item) => item.question)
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
