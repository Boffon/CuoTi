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
