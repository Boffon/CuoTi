import type { LayoutCols } from '../types'

/**
 * 列表版式（每行几列）。
 *
 * 设计要点：
 * 1. 只提供「一列 / 两列 / 四列」三种，够用且不出现 3 列这种中间态；
 * 2. 用户选的是「期望列数」，实际列数还要看可用宽度——窗口窄了自动降级，
 *    而不是把卡片压到 100px 挤成一团；
 * 3. 降级逐级进行（4 → 2 → 1），保证任何时候都「排得整齐」。
 */

export interface LayoutModeOption {
  cols: LayoutCols
  label: string
  hint: string
}

export const LAYOUT_COL_OPTIONS: LayoutModeOption[] = [
  { cols: 1, label: '单列', hint: '每行 1 列 · 图片在左、题干在右，适合逐题精读' },
  { cols: 2, label: '双列', hint: '每行 2 列 · 默认版式，题量与阅读兼顾' },
  { cols: 4, label: '四列', hint: '每行 4 列 · 紧凑模式，适合快速扫题；窗口偏窄时自动降为 2 列' }
]

export const DEFAULT_LAYOUT_COLS: LayoutCols = 2

/** 卡片之间的水平/垂直间距，和 style.css 的 .layout-grid gap 保持一致 */
export const LAYOUT_GAP = 12

/**
 * 每档版式允许的最小卡片宽度。
 * 四列是紧凑档（缩略图更小、字号降一号），所以门槛比双列低；
 * 双列仍然按正常的可读宽度来卡，避免两列也挤。
 */
export interface LayoutMinWidth {
  two: number
  four: number
}

export const DEFAULT_MIN_WIDTH: LayoutMinWidth = { two: 232, four: 168 }

/** 兼容老数据与脏数据：非法值一律回到默认双列 */
export function normalizeLayoutCols(value: unknown): LayoutCols {
  return value === 1 || value === 2 || value === 4 ? value : DEFAULT_LAYOUT_COLS
}

/**
 * 按可用宽度算出实际列数（降级只降不升，永不越过用户选择）。
 *
 * @param requested 用户选择的列数
 * @param width     网格容器的可用宽度（px）；0 表示还没测量，先按用户选择渲染
 * @param mins      各档的最小卡片宽度
 */
export function effectiveColumns(
  requested: LayoutCols,
  width: number,
  mins: LayoutMinWidth = DEFAULT_MIN_WIDTH,
  gap: number = LAYOUT_GAP
): number {
  const want = normalizeLayoutCols(requested)
  if (!width || width <= 0) return want
  if (want === 1) return 1
  const fits = (n: number, min: number) => width >= n * min + (n - 1) * gap
  const fitsTwo = fits(2, mins.two)
  if (want === 2) return fitsTwo ? 2 : 1
  // 四列装不下时先退两列，两列也装不下才退单列
  if (fits(4, mins.four)) return 4
  return fitsTwo ? 2 : 1
}

/** 实际列数是否比用户选择的少（用于界面提示「已自动降级」） */
export function isDegraded(requested: LayoutCols, actual: number): boolean {
  return actual < normalizeLayoutCols(requested)
}

/** 卡片密度类名跟着「实际列数」走，四列被降成两列时样式也一起退回双列 */
export function gridColsClass(actual: number): string {
  return `cols-${actual >= 4 ? 4 : actual === 2 ? 2 : 1}`
}
