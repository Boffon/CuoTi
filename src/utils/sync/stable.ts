/**
 * 稳定序列化 + 双哈希。
 *
 * 合并时判断「某一行自上次同步后有没有被改过」，靠的是内容哈希：
 * 只要序列化稳定（键排序、忽略 undefined），两台设备对同一份数据算出的哈希就一致。
 * 用两个不同算法的 32 位哈希拼起来，避免单哈希偶发碰撞导致漏改。
 */

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const object = value as Record<string, unknown>
  const keys = Object.keys(object)
    .filter((key) => object[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`).join(',')}}`
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function djb2(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function hashValue(value: unknown): string {
  const text = typeof value === 'string' ? value : stableStringify(value)
  return `${fnv1a(text)}${djb2(text)}:${text.length}`
}
