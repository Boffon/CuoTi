<script setup lang="ts">
import { computed } from 'vue'
import type { LayoutCols } from '../types'
import { LAYOUT_COL_OPTIONS, isDegraded, normalizeLayoutCols } from '../utils/layoutMode'

/**
 * 版式切换：每行 1 / 2 / 4 列。
 *
 * - 图标是现画的小格子，和真实排列一一对应，不依赖图标库；
 * - `effective` 传实际渲染列数，窄窗口被降级时按钮下方给一句说明，
 *   避免用户以为「点了四列没反应」。
 */
const props = defineProps<{
  modelValue: LayoutCols
  /** 实际渲染列数；不传则视为与选择一致 */
  effective?: number
}>()

const emit = defineEmits<{ 'update:modelValue': [LayoutCols] }>()

const current = computed(() => normalizeLayoutCols(props.modelValue))
const actual = computed(() => props.effective ?? current.value)
const degraded = computed(() => isDegraded(current.value, actual.value))

/** 把「每行几列」画成 16×16 的小格子：1 列一块、2 列两块、4 列四块 */
const bars: Record<LayoutCols, { x: number; y: number; w: number; h: number }[]> = {
  1: [{ x: 1.5, y: 2, w: 13, h: 12 }],
  2: [
    { x: 1.5, y: 2, w: 6, h: 12 },
    { x: 8.5, y: 2, w: 6, h: 12 }
  ],
  4: [
    { x: 1.5, y: 2, w: 2.6, h: 12 },
    { x: 5.2, y: 2, w: 2.6, h: 12 },
    { x: 8.9, y: 2, w: 2.6, h: 12 },
    { x: 12.6, y: 2, w: 2.6, h: 12 }
  ]
}

function pick(cols: LayoutCols) {
  if (cols === current.value) return
  emit('update:modelValue', cols)
}
</script>

<template>
  <div class="layout-switch" :class="{ 'is-degraded': degraded }">
    <span class="layout-switch-label">版式</span>
    <div class="layout-switch-group" role="group" aria-label="每行显示列数">
      <button
        v-for="opt in LAYOUT_COL_OPTIONS"
        :key="opt.cols"
        type="button"
        class="layout-switch-btn"
        :class="{ active: opt.cols === current }"
        :title="opt.hint"
        :aria-label="`每行 ${opt.cols} 列 · ${opt.label}`"
        :aria-pressed="opt.cols === current"
        @click="pick(opt.cols)"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <rect
            v-for="(bar, index) in bars[opt.cols]"
            :key="index"
            :x="bar.x"
            :y="bar.y"
            :width="bar.w"
            :height="bar.h"
            rx="1.6"
            fill="currentColor"
          />
        </svg>
        <span class="layout-switch-text">{{ opt.label }}</span>
      </button>
    </div>
    <span v-if="degraded" class="layout-switch-note" :title="`当前窗口只能放下 ${actual} 列，已自动降级；拉宽窗口即可恢复`">
      按 {{ actual }} 列显示
    </span>
  </div>
</template>
