<script setup lang="ts">
import { computed } from 'vue'
import {
  IMAGE_SCALE_MAX,
  IMAGE_SCALE_MIN,
  IMAGE_SCALE_STEP,
  imageScaleLabel,
  normalizeImageScale
} from '../utils/image'

const props = withDefaults(
  defineProps<{
    modelValue?: number | null
    disabled?: boolean
    /** 紧凑模式：只显示滑块与百分比，用于列表行内 */
    compact?: boolean
  }>(),
  { modelValue: null, disabled: false, compact: true }
)

const emit = defineEmits<{ (event: 'update:modelValue', value: number | null): void }>()

const current = computed(() => normalizeImageScale(props.modelValue))
const isAuto = computed(() => current.value == null)
const label = computed(() => imageScaleLabel(props.modelValue))
/** 「自动」时滑块停在 100%，拖动即进入手动模式 */
const sliderValue = computed(() => Math.round((current.value ?? IMAGE_SCALE_MAX) * 100))

function apply(value: number): void {
  const next = Number(value) / 100
  if (next >= IMAGE_SCALE_MAX) {
    emit('update:modelValue', IMAGE_SCALE_MAX)
    return
  }
  emit('update:modelValue', Math.min(IMAGE_SCALE_MAX, Math.max(IMAGE_SCALE_MIN, next)))
}

function onInput(event: Event): void {
  apply(Number((event.target as HTMLInputElement).value))
}

function step(delta: number): void {
  apply(sliderValue.value + Math.round(delta * 100))
}

function toggleAuto(): void {
  emit('update:modelValue', isAuto.value ? IMAGE_SCALE_MAX : null)
}

const hint = computed(() =>
  isAuto.value
    ? '自动：按原图尺寸显示，小图不放大'
    : `${label.value}：占内容区宽度的 ${label.value}，点击「自动」恢复原图尺寸`
)
</script>

<template>
  <div class="size-ctrl" :class="{ 'is-auto': isAuto, 'is-disabled': disabled }" :title="hint">
    <button class="size-btn" type="button" :disabled="disabled || sliderValue <= IMAGE_SCALE_MIN * 100" @click="step(-0.05)">−</button>
    <input
      class="size-range"
      type="range"
      :min="IMAGE_SCALE_MIN * 100"
      :max="IMAGE_SCALE_MAX * 100"
      :step="IMAGE_SCALE_STEP * 100"
      :value="sliderValue"
      :disabled="disabled"
      @input="onInput"
    />
    <button class="size-btn" type="button" :disabled="disabled || sliderValue >= IMAGE_SCALE_MAX * 100" @click="step(0.05)">+</button>
    <button class="size-value" type="button" :disabled="disabled" @click="toggleAuto">{{ label }}</button>
  </div>
</template>

<style scoped>
.size-ctrl {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 1px 4px 1px 3px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: #fbfcff;
  flex-shrink: 0;
}
.size-ctrl.is-auto {
  background: #f7f8fc;
  border-color: #e6e8f4;
}
.size-btn {
  width: 16px;
  height: 16px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  line-height: 1;
  display: grid;
  place-items: center;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
}
.size-btn:hover:not(:disabled) {
  background: #eceefb;
  color: var(--accent-dark);
}
.size-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.size-range {
  width: 72px;
  height: 14px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
  background: transparent;
}
.size-range:disabled {
  cursor: default;
  opacity: 0.5;
}
.size-value {
  min-width: 40px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  padding: 0 2px;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--accent-dark);
  font-weight: 600;
  cursor: pointer;
  text-align: right;
  flex-shrink: 0;
}
.size-value:hover:not(:disabled) {
  background: #eceefb;
}
.is-auto .size-value {
  color: var(--text-3);
  font-weight: 500;
}
.is-disabled {
  opacity: 0.6;
}
</style>
