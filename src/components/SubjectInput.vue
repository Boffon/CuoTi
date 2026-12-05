<script setup lang="ts">
import { computed } from 'vue'
import { COMMON_SUBJECTS } from '../types'

/**
 * 学科输入框：自由文本 + 候选建议 + 可选快捷按钮。
 * 学科不做枚举限制（「道德与法治」「通用技术」都要能填），候选只用于减少打字。
 */
const props = withDefaults(
  defineProps<{
    modelValue: string
    /** 来自现有数据的候选（已用过的学科、学员报读科目等），会与常用学科合并去重 */
    options?: string[]
    placeholder?: string
    /** 显示常用学科的快捷按钮 */
    chips?: boolean
    /** 紧凑模式：只渲染输入框，用于侧栏属性面板 */
    compact?: boolean
  }>(),
  {
    options: () => [],
    placeholder: '例如：物理',
    chips: false,
    compact: false
  }
)

const emit = defineEmits<{ 'update:modelValue': [string]; commit: [string] }>()

/** datalist 需要全局唯一 id，同一页面可能有多个输入框 */
const listId = `subject-suggest-${Math.random().toString(36).slice(2, 9)}`

const suggestions = computed(() =>
  Array.from(new Set([...COMMON_SUBJECTS, ...props.options.map((item) => item.trim())].filter(Boolean)))
)

/** 快捷按钮只放常用学科，避免长尾候选把面板撑开 */
const quickChips = computed(() => {
  if (!props.chips) return []
  const used = new Set(props.options.map((item) => item.trim()).filter(Boolean))
  const extra = Array.from(used).filter((item) => !COMMON_SUBJECTS.includes(item))
  return [...COMMON_SUBJECTS, ...extra]
})

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

/** change 只在失焦或回车时触发，适合「改完即落盘」的场景 */
function onChange(event: Event) {
  emit('commit', (event.target as HTMLInputElement).value.trim())
}

function pick(value: string) {
  emit('update:modelValue', value)
  emit('commit', value)
}
</script>

<template>
  <div class="subject-input" :class="{ compact }">
    <input
      class="input"
      :value="modelValue"
      :list="listId"
      :placeholder="placeholder"
      spellcheck="false"
      @input="onInput"
      @change="onChange"
    />
    <datalist :id="listId">
      <option v-for="item in suggestions" :key="item" :value="item" />
    </datalist>

    <div v-if="chips && quickChips.length" class="subject-chips">
      <button
        v-for="item in quickChips"
        :key="item"
        type="button"
        class="chip-btn"
        :class="{ active: modelValue.trim() === item }"
        @click="pick(item)"
      >
        {{ item }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.subject-input {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}
.subject-input.compact {
  flex: 1;
  min-width: 0;
}
.subject-input.compact .input {
  width: 100%;
}
.subject-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip-btn {
  height: 23px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: #fff;
  color: var(--text-2);
  font-size: 11.5px;
  cursor: pointer;
  transition: all 0.14s;
}
.chip-btn:hover {
  border-color: #c7ceee;
  color: var(--accent);
}
.chip-btn.active {
  background: var(--accent-soft);
  border-color: #c7c5f7;
  color: var(--accent);
  font-weight: 600;
}
</style>
