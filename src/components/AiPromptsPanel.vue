<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { AlertTriangle, Check, Loader2, RotateCcw, Save, Sparkles } from 'lucide-vue-next'
import AppModal from './AppModal.vue'
import { resetAllAiPrompts, saveAiPrompts, state } from '../store'
import { DEFAULT_PROMPTS, PROMPT_ITEMS, isPromptCustomized } from '../utils/prompts'
import { toast } from '../composables/toast'
import type { AiPromptKey, AiPrompts } from '../types'

const selectedKey = ref<AiPromptKey>(PROMPT_ITEMS[0].key)
const saving = ref(false)
const confirmResetAll = ref(false)

/** 本地编辑草稿：始终展示实际生效的提示词文本（自定义优先，否则显示默认） */
const draft = reactive<Record<AiPromptKey, string>>({
  questionLayout: '',
  answerLayout: '',
  recommendKnowledge: '',
  analyzeQuestion: '',
  statsReport: '',
  checkinAnalysis: ''
})

function loadFromStore() {
  const saved = state.settings.aiPrompts ?? {}
  for (const item of PROMPT_ITEMS) {
    draft[item.key] = (saved[item.key] ?? '').trim() || DEFAULT_PROMPTS[item.key]
  }
}

watch(() => state.settings.aiPrompts, loadFromStore, { immediate: true, deep: true })

const currentMeta = computed(
  () => PROMPT_ITEMS.find((item) => item.key === selectedKey.value) ?? PROMPT_ITEMS[0]
)

const isCurrentDefault = computed(
  () => draft[selectedKey.value].trim() === DEFAULT_PROMPTS[selectedKey.value].trim()
)

const hasUnsavedChanges = computed(() => {
  const saved = state.settings.aiPrompts ?? {}
  return PROMPT_ITEMS.some((item) => {
    const savedEffective = (saved[item.key] ?? '').trim() || DEFAULT_PROMPTS[item.key].trim()
    return draft[item.key].trim() !== savedEffective
  })
})

const customizedCount = computed(
  () => PROMPT_ITEMS.filter((item) => draft[item.key].trim() !== DEFAULT_PROMPTS[item.key].trim()).length
)

function isItemCustomized(key: AiPromptKey): boolean {
  return draft[key].trim() !== DEFAULT_PROMPTS[key].trim()
}

function isItemSavedCustomized(key: AiPromptKey): boolean {
  return isPromptCustomized(key, state.settings.aiPrompts)
}

function resetCurrentPrompt() {
  draft[selectedKey.value] = DEFAULT_PROMPTS[selectedKey.value]
  toast(`已将「${currentMeta.value.label}」恢复为默认提示词，记得点击「保存提示词」生效`, 'info', 3000)
}

async function saveAll() {
  saving.value = true
  try {
    const payload: AiPrompts = {}
    for (const item of PROMPT_ITEMS) {
      const value = draft[item.key].trim()
      if (value && value !== DEFAULT_PROMPTS[item.key].trim()) {
        payload[item.key] = value
      }
    }
    await saveAiPrompts(payload)
    toast('AI 提示词配置已保存并生效', 'success', 2800)
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  } finally {
    saving.value = false
  }
}

async function doResetAll() {
  confirmResetAll.value = false
  saving.value = true
  try {
    await resetAllAiPrompts()
    loadFromStore()
    toast('已将全部 AI 功能恢复为默认提示词', 'success', 3000)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="prompts-shell">
    <aside class="prompt-sidebar">
      <div class="prompt-sidebar-head">
        <div class="section-title" style="margin: 0">
          <Sparkles :size="15" style="color: var(--accent)" /> AI 功能列表
        </div>
        <span class="hint">{{ customizedCount }}/{{ PROMPT_ITEMS.length }} 已自定义</span>
      </div>

      <div class="prompt-list">
        <button
          v-for="item in PROMPT_ITEMS"
          :key="item.key"
          type="button"
          class="prompt-item"
          :class="{ active: selectedKey === item.key }"
          @click="selectedKey = item.key"
        >
          <div class="prompt-item-top">
            <span class="prompt-item-name">{{ item.label }}</span>
            <span v-if="isItemCustomized(item.key)" class="custom-pill">已自定义</span>
          </div>
          <div class="prompt-item-sub">
            <span class="cat-tag">{{ item.category }}</span>
            <span v-if="isItemSavedCustomized(item.key) !== isItemCustomized(item.key)" class="unsaved-dot">未保存</span>
          </div>
        </button>
      </div>
    </aside>

    <section class="prompt-editor">
      <div class="prompt-editor-head">
        <div style="min-width: 0">
          <div class="prompt-title-row">
            <h3>{{ currentMeta.label }}</h3>
            <span class="badge" :class="isCurrentDefault ? 'badge-gray' : 'badge-indigo'">
              {{ isCurrentDefault ? '默认提示词' : '自定义提示词' }}
            </span>
          </div>
          <p class="prompt-desc">{{ currentMeta.desc }}</p>
        </div>

        <div class="prompt-actions">
          <button
            type="button"
            class="btn btn-sm"
            :disabled="isCurrentDefault || saving"
            @click="resetCurrentPrompt"
          >
            <RotateCcw :size="13" /> 恢复默认提示词
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="(!customizedCount && !Object.keys(state.settings.aiPrompts ?? {}).length) || saving"
            @click="confirmResetAll = true"
          >
            全部恢复默认
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="saving || !hasUnsavedChanges"
            @click="saveAll"
          >
            <Loader2 v-if="saving" :size="13" class="spin" />
            <Save v-else :size="13" />
            {{ hasUnsavedChanges ? '保存提示词' : '已保存' }}
          </button>
        </div>
      </div>

      <div v-if="currentMeta.caution" class="prompt-caution">
        <AlertTriangle :size="14" style="flex-shrink: 0" />
        <span>{{ currentMeta.caution }}</span>
      </div>

      <div class="prompt-textarea-wrap">
        <textarea
          v-model="draft[selectedKey]"
          class="prompt-textarea"
          spellcheck="false"
          placeholder="请输入该 AI 功能的系统提示词；留空保存将自动使用默认提示词…"
        />
      </div>

      <div class="prompt-footer">
        <span class="hint">
          字符数：{{ draft[selectedKey].length }} ·
          {{ hasUnsavedChanges ? '有未保存修改，点击右上角「保存提示词」后立即全局生效' : '当前配置已生效' }}
        </span>
        <span v-if="!hasUnsavedChanges" class="saved-ok"><Check :size="12" /> 已同步</span>
      </div>
    </section>

    <AppModal v-if="confirmResetAll" title="恢复全部默认提示词？" @close="confirmResetAll = false">
      <template #description>
        这会清除所有 6 个 AI 功能的自定义提示词，恢复为系统出厂默认设置。
      </template>
      <template #actions>
        <button class="btn" @click="confirmResetAll = false">取消</button>
        <button class="btn btn-primary" @click="doResetAll">确认恢复默认</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.prompts-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
  background: var(--bg);
}
.prompt-sidebar {
  width: 276px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: #fbfcff;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.prompt-sidebar-head {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  background: #fff;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.prompt-list {
  flex: 1;
  overflow: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.prompt-item {
  width: 100%;
  text-align: left;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: pointer;
  transition: all 0.14s;
}
.prompt-item:hover {
  border-color: #c7d0ee;
}
.prompt-item.active {
  border-color: var(--accent);
  background: #f5f7ff;
  box-shadow: 0 0 0 2px rgba(79, 70, 229, 0.08);
}
.prompt-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.prompt-item-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.custom-pill {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: #eef1ff;
  color: #4338ca;
  flex-shrink: 0;
}
.prompt-item-sub {
  margin-top: 5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-3);
}
.cat-tag {
  padding: 1px 6px;
  border-radius: 5px;
  background: #f3f5fa;
  color: var(--text-2);
}
.unsaved-dot {
  color: #d97706;
  font-weight: 600;
}
.prompt-editor {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 16px 20px;
  gap: 12px;
}
.prompt-editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.prompt-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.prompt-title-row h3 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
}
.prompt-desc {
  margin: 5px 0 0;
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.6;
}
.prompt-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  flex-wrap: wrap;
}
.prompt-caution {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 8px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  color: #92400e;
  font-size: 12px;
  line-height: 1.5;
}
.prompt-textarea-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
}
.prompt-textarea {
  flex: 1;
  width: 100%;
  min-height: 260px;
  resize: none;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #fff;
  color: var(--text);
  font-family: ui-monospace, 'Cascadia Mono', 'Microsoft YaHei', monospace;
  font-size: 13px;
  line-height: 1.7;
  box-sizing: border-box;
}
.prompt-textarea:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.1);
}
.prompt-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.saved-ok {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #0f7d52;
  font-weight: 600;
}
.spin {
  animation: spin 0.8s linear infinite;
}
</style>
