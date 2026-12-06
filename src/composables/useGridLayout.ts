import { computed, onBeforeUnmount, ref, watch, type CSSProperties, type Ref } from 'vue'
import type { LayoutCols } from '../types'
import { DEFAULT_MIN_WIDTH, LAYOUT_GAP, effectiveColumns, gridColsClass, type LayoutMinWidth } from '../utils/layoutMode'

/**
 * 卡片网格的「按可用宽度自适应列数」。
 *
 * 为什么不用 CSS media query：卡片网格的可用宽度取决于侧栏、编辑面板是否展开，
 * 和窗口宽度并不是一回事（1440 窗口的错题本正文可能只有 830px）。
 * 直接量容器宽度，量出来多少就排多少列，才真的叫「适配不同屏幕尺寸」。
 */
export function useGridLayout(requested: Ref<LayoutCols>, mins: Partial<LayoutMinWidth> = {}) {
  const limits: LayoutMinWidth = { ...DEFAULT_MIN_WIDTH, ...mins }
  const gridEl = ref<HTMLElement | null>(null)
  const width = ref(0)
  let observer: ResizeObserver | null = null

  function observe(node: HTMLElement | null) {
    observer?.disconnect()
    observer = null
    if (!node) return
    width.value = node.clientWidth
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0
      // 1px 以内不动，避免拖窗口时反复重排
      if (Math.abs(next - width.value) > 1) width.value = next
    })
    observer.observe(node)
  }

  // 网格是 v-else 渲染的：题库为空时不挂载，等它出现再开始量
  watch(gridEl, observe, { flush: 'post' })
  onBeforeUnmount(() => observer?.disconnect())

  const cols = computed(() => effectiveColumns(requested.value, width.value, limits, LAYOUT_GAP))
  const gridClass = computed(() => gridColsClass(cols.value))
  const gridStyle = computed<CSSProperties>(() => ({
    gridTemplateColumns: `repeat(${cols.value}, minmax(0, 1fr))`
  }))

  return { gridEl, cols, gridClass, gridStyle }
}
