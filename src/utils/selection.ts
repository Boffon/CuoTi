/** 切换单个 id 的勾选状态；已勾选则移除，否则追加到末尾 */
export function toggleIdSelection(ids: number[], id: number): number[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]
}

/** 全选一批候选项：保留其它已选项，候选项内按传入顺序去重追加 */
export function selectAllIds(ids: number[], candidateIds: number[]): number[] {
  return Array.from(new Set([...ids, ...candidateIds]))
}

/**
 * 反选一批候选项：只切换候选项，不影响筛选结果之外的勾选。
 * 已勾选的候选项被移除，未勾选的候选项按候选顺序追加。
 */
export function invertIdSelection(ids: number[], candidateIds: number[]): number[] {
  const candidates = Array.from(new Set(candidateIds))
  const candidateSet = new Set(candidates)
  const selectedSet = new Set(ids)
  return [
    ...ids.filter((id) => !candidateSet.has(id)),
    ...candidates.filter((id) => !selectedSet.has(id))
  ]
}
