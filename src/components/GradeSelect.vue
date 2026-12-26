<script setup lang="ts">
import { computed } from 'vue'
import { GRADE_GROUPS, GRADES } from '../types'

/**
 * 年级选择器：按小学 / 初中 / 高中分组，区分上/下学期。
 * 旧数据里不带学期的值（如「高一」「九年级」）会保留成一个可选旧值，
 * 避免打开编辑表单时当前值不在列表里而被清空。
 */
const props = defineProps<{
  modelValue: string
  /** 允许空值（未设置年级） */
  allowEmpty?: boolean
  emptyLabel?: string
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const legacy = computed(() => {
  const value = (props.modelValue ?? '').trim()
  return value && !GRADES.includes(value) ? props.modelValue : ''
})

function onChange(event: Event) {
  emit('update:modelValue', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <select :value="modelValue" @change="onChange">
    <option v-if="allowEmpty" value="">{{ emptyLabel || '未设置' }}</option>
    <option v-if="legacy" :value="modelValue">{{ legacy }}（旧）</option>
    <optgroup v-for="group in GRADE_GROUPS" :key="group.label" :label="group.label">
      <option v-for="item in group.options" :key="item" :value="item">{{ item }}</option>
    </optgroup>
  </select>
</template>
