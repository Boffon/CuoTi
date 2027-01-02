<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CloudUpload,
  Copy,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  ListOrdered,
  Loader2,
  MessageSquareCode,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Sliders,
  Sparkles,
  Trash2
} from 'lucide-vue-next'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import AppModal from '../components/AppModal.vue'
import AiPromptsPanel from '../components/AiPromptsPanel.vue'
import {
  defaultProfileName,
  defaultSettings,
  defaultWebdav,
  deleteAiProfile,
  newProfileId,
  normalizeAiProfiles,
  reloadStore,
  runWebdavSync,
  saveSettings,
  saveWebdavConfig,
  state,
  switchAiProfile,
  syncState,
  testWebdavNow,
  ui,
  upsertAiProfile,
  validateWebdavConfig
} from '../store'
import { db } from '../db'
import { clearImageCache } from '../utils/questionImages'
import { PROVIDER_PRESETS, listModels, testConnection } from '../utils/ai'
import { PROMPT_ITEMS, isPromptCustomized } from '../utils/prompts'
import { disposeAllSources } from '../utils/source'
import { changeDataDir, getStorageState, openDataDir } from '../utils/storage'
import { checkRemotePath, checkWebdavUrl, DEFAULT_REMOTE_PATH, SYNC_TIMEOUT_OPTIONS } from '../utils/webdav'
import { SYNC_STORE_LABELS } from '../utils/sync/types'
import { toast } from '../composables/toast'
import { DEFAULT_EXPORT_TYPE_ORDER, type AiProfile } from '../types'
import { normalizeExportTypeOrder } from '../utils/questionOrder'

const desktop = isTauri()
const settingsTab = ref<'general' | 'prompts'>('general')

const customizedPromptCount = computed(
  () => PROMPT_ITEMS.filter((item) => isPromptCustomized(item.key, state.settings.aiPrompts)).length
)

/** 多模型配置档案列表与当前编辑态 */
const aiProfiles = computed(() => normalizeAiProfiles(state.settings).aiProfiles)
const activeProfileId = computed(() => normalizeAiProfiles(state.settings).activeAiProfileId)
const editingProfileId = ref(activeProfileId.value)
const profileName = ref('')
const ai = reactive({ ...state.settings.ai })
const modelOptions = ref<{ id: string; label: string; vision: boolean }[]>([])
const loadingModels = ref(false)
const showKey = ref(false)
const saving = ref(false)
const testing = ref(false)
const dataDir = ref('')
const pendingDir = ref('')
const applyingDir = ref(false)
const confirmClear = ref(false)

/** 导出默认题型顺序：草稿调整，点「保存为默认顺序」后写入设置，后续导出沿用同一顺序 */
const savedTypeOrder = computed(() => normalizeExportTypeOrder(state.settings.exportTypeOrder))
const typeOrderDraft = ref<string[]>(normalizeExportTypeOrder(state.settings.exportTypeOrder))
const typeOrderDirty = computed(() => typeOrderDraft.value.join('|') !== savedTypeOrder.value.join('|'))
const typeOrderIsDefault = computed(() => typeOrderDraft.value.join('|') === DEFAULT_EXPORT_TYPE_ORDER.join('|'))
const savingTypeOrder = ref(false)

// 已保存顺序变化（保存成功 / 重新加载数据）时同步草稿
watch(
  () => savedTypeOrder.value.join('|'),
  (key) => {
    typeOrderDraft.value = key ? key.split('|') : [...DEFAULT_EXPORT_TYPE_ORDER]
  }
)

function moveTypeOrder(index: number, delta: number): void {
  const target = index + delta
  if (target < 0 || target >= typeOrderDraft.value.length) return
  const next = [...typeOrderDraft.value]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  typeOrderDraft.value = next
}

function resetTypeOrder(): void {
  typeOrderDraft.value = [...DEFAULT_EXPORT_TYPE_ORDER]
}

async function saveTypeOrder(): Promise<void> {
  if (!typeOrderDirty.value) return
  savingTypeOrder.value = true
  try {
    const next = normalizeExportTypeOrder(typeOrderDraft.value)
    await saveSettings({ exportTypeOrder: next })
    typeOrderDraft.value = [...next]
    toast('已保存默认导出题型顺序，之后的导出按此顺序排列', 'success', 2800)
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    savingTypeOrder.value = false
  }
}

function loadProfileIntoForm(profile: AiProfile) {
  editingProfileId.value = profile.id
  profileName.value = profile.name
  Object.assign(ai, { ...defaultSettings.ai, ...profile.config })
  modelOptions.value = []
}

watch(
  activeProfileId,
  (id) => {
    const found = aiProfiles.value.find((item) => item.id === id)
    if (found) loadProfileIntoForm(found)
  },
  { immediate: true }
)

async function pickProfile(profile: AiProfile) {
  if (profile.id === activeProfileId.value && editingProfileId.value === profile.id) return
  await switchAiProfile(profile.id)
  loadProfileIntoForm(profile)
  toast(`已切换到模型配置「${profile.name}」`, 'success', 2400)
}

function startNewProfile() {
  const fresh: AiProfile = {
    id: newProfileId(),
    name: `模型配置 ${aiProfiles.value.length + 1}`,
    config: {
      ...defaultSettings.ai,
      provider: 'custom',
      baseUrl: '',
      model: '',
      visionModel: '',
      apiKey: ''
    }
  }
  loadProfileIntoForm(fresh)
  toast('已新建空白配置，填好后点击「保存并启用」即可加入列表', 'info', 3000)
}

async function duplicateCurrentProfile() {
  const copy: AiProfile = {
    id: newProfileId(),
    name: `${profileName.value.trim() || defaultProfileName(ai)}（副本）`,
    config: { ...ai }
  }
  const saved = await upsertAiProfile(copy, true)
  loadProfileIntoForm(saved)
  toast(`已复制并切换到「${saved.name}」`, 'success', 2600)
}

async function removeProfile(profile: AiProfile) {
  if (aiProfiles.value.length <= 1) {
    toast('至少保留一个模型配置', 'warning', 2400)
    return
  }
  const ok = await deleteAiProfile(profile.id)
  if (ok) {
    const current = aiProfiles.value.find((item) => item.id === activeProfileId.value) ?? aiProfiles.value[0]
    if (current) loadProfileIntoForm(current)
    toast(`已删除模型配置「${profile.name}」`, 'success', 2600)
  }
}

/** WebDAV 同步表单；保存前不写库，避免边输边写 */
const dav = reactive({ ...defaultWebdav(), ...(state.settings.webdav ?? {}) })
const showDavPassword = ref(false)
const savingDav = ref(false)
const confirmOverwrite = ref(false)

/** 表单即时校验：未填写时不报错，避免刚进页面就一片红 */
const formCheck = computed(() => {
  if (!dav.url.trim()) return { ok: false, error: '', warning: undefined as string | undefined }
  const url = checkWebdavUrl(dav.url)
  if (!url.ok) return { ok: false, error: url.error ?? '', warning: undefined }
  const file = checkRemotePath(dav.remotePath)
  if (!file.ok) return { ok: false, error: file.error ?? '', warning: undefined }
  return { ok: true, error: '', warning: url.warning }
})

function storeLabel(store: string): string {
  if (store === 'settings') return '设置'
  return SYNC_STORE_LABELS[store as keyof typeof SYNC_STORE_LABELS] ?? store
}
const davLastAt = computed(() => {
  const value = state.settings.webdav?.lastSyncAt
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
})

function davSnapshot() {
  return {
    url: dav.url,
    username: dav.username,
    password: dav.password,
    remotePath: dav.remotePath,
    timeoutMs: dav.timeoutMs,
    insecure: dav.insecure
  }
}

/** 同步前先把表单落盘：用户改完地址直接点同步也能生效 */
async function persistDav(): Promise<boolean> {
  // 校验的是「表单当前值」，不是已保存值：首次配置时数据库里还没有 webdav 记录
  const check = validateWebdavConfig(davSnapshot())
  if (!check.ok) {
    toast(check.error ?? '请先补全 WebDAV 配置', 'warning', 4200)
    return false
  }
  // 明文 http 的提醒交给同步流程（每次会话一次），这里只保证保存能过
  savingDav.value = true
  try {
    await saveWebdavConfig(davSnapshot())
    Object.assign(dav, state.settings.webdav ?? {})
    return true
  } finally {
    savingDav.value = false
  }
}

async function saveDav() {
  if (!(await persistDav())) return
  toast('WebDAV 配置已保存到本机', 'success')
}

async function testDav() {
  if (!(await persistDav())) return
  await testWebdavNow()
}

async function syncNow(overwrite = false) {
  if (!(await persistDav())) return
  confirmOverwrite.value = false
  await runWebdavSync({ overwriteRemote: overwrite })
}

const providerOptions: { key: 'deepseek' | 'qwen' | 'siliconflow' | 'custom'; label: string }[] = [
  { key: 'siliconflow', label: '硅基流动' },
  { key: 'deepseek', label: 'DeepSeek' },
  { key: 'qwen', label: '通义千问' },
  { key: 'custom', label: '自定义' }
]

const providerHint = computed(() =>
  ai.provider === 'custom'
    ? '支持任何 OpenAI 兼容接口（含本机 Ollama / LM Studio / vLLM）；桌面端自动绕过跨域与系统代理直连本地模型。'
    : PROVIDER_PRESETS[ai.provider].hint
)

const localUrlPresets = [
  { label: 'Ollama (11434)', url: 'http://127.0.0.1:11434/v1' },
  { label: 'LM Studio (1234)', url: 'http://127.0.0.1:1234/v1' },
  { label: 'vLLM / 通用 (8000)', url: 'http://127.0.0.1:8000/v1' }
]

function applyLocalPreset(url: string) {
  ai.provider = 'custom'
  ai.baseUrl = url
  modelOptions.value = []
}

function onProviderChange() {
  if (ai.provider === 'custom') return
  const preset = PROVIDER_PRESETS[ai.provider]
  ai.baseUrl = preset.baseUrl
  if (preset.model) ai.model = preset.model
  if (preset.visionModel) ai.visionModel = preset.visionModel
  modelOptions.value = []
}

/** 拉取模型列表（支持本地无密钥服务与在线服务商） */
async function fetchModels() {
  if (!ai.baseUrl.trim()) {
    toast('请先填写接口地址（Base URL）', 'warning')
    return
  }
  loadingModels.value = true
  try {
    const rows = await listModels({ ...ai })
    modelOptions.value = rows
    toast(`已获取 ${rows.length} 个模型，可直接从下拉选择`, 'success', 3600)
  } catch (error) {
    toast((error as Error).message || '拉取失败', 'error', 5200)
  } finally {
    loadingModels.value = false
  }
}

function applyModel(id: string) {
  ai.model = id
}

function onModelSelect(event: Event) {
  applyModel((event.target as HTMLSelectElement).value)
}

function onTimeoutInput(event: Event) {
  const seconds = Number((event.target as HTMLInputElement).value) || 60
  ai.timeoutMs = Math.max(10, Math.min(300, seconds)) * 1000
}

async function saveAll() {
  saving.value = true
  try {
    const saved = await upsertAiProfile(
      {
        id: editingProfileId.value || newProfileId(),
        name: profileName.value.trim() || defaultProfileName(ai),
        config: { ...ai }
      },
      true
    )
    loadProfileIntoForm(saved)
    toast(`模型配置「${saved.name}」已保存并设为当前使用`, 'success', 2800)
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    saving.value = false
  }
}

async function runTest() {
  if (!ai.baseUrl.trim()) {
    toast('请先填写接口地址（Base URL）', 'warning')
    return
  }
  testing.value = true
  try {
    const reply = await testConnection({ ...ai })
    toast(`连接成功：${reply.slice(0, 40)}`, 'success', 4200)
  } catch (error) {
    toast((error as Error).message || '连接失败', 'error', 5600)
  } finally {
    testing.value = false
  }
}

async function loadStorageInfo() {
  if (!desktop) {
    dataDir.value = '浏览器 IndexedDB（开发模式）'
    return
  }
  try {
    dataDir.value = (await getStorageState()).dataDir
  } catch (error) {
    toast('读取数据目录失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  }
}

async function openStorageDir() {
  try {
    await openDataDir()
  } catch (error) {
    toast('打开目录失败：' + ((error as Error).message || '未知错误'), 'error', 4200)
  }
}

async function pickStorageDir() {
  const dir = await open({ directory: true, multiple: false, defaultPath: dataDir.value })
  if (typeof dir === 'string' && dir !== dataDir.value) pendingDir.value = dir
}

async function applyDirChange() {
  if (!pendingDir.value) return
  applyingDir.value = true
  try {
    const info = await changeDataDir(pendingDir.value)
    dataDir.value = info.dataDir
    pendingDir.value = ''
    await reloadStore()
    Object.assign(ai, state.settings.ai)
    toast('数据目录已切换到：' + info.dataDir, 'success', 4200)
  } catch (error) {
    toast('切换数据目录失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    applyingDir.value = false
  }
}

async function clearAllData() {
  await disposeAllSources()
  await db.clear('questions')
  await db.clear('papers')
  await db.clear('files')
  await db.clear('assets')
  clearImageCache()
  await db.clear('knowledge')
  await db.clear('students')
  await db.clear('sessions')
  await db.clear('attempts')
  state.questions = []
  state.papers = []
  state.knowledge = []
  state.students = []
  state.sessions = []
  state.attempts = []
  ui.activeStudentId = null
  ui.activePaperId = null
  ui.activeQuestionId = null
  ui.exportIds = []
  ui.bankKeyword = ''
  ui.cutPageByPaper = {}
  ui.view = 'students'
  confirmClear.value = false
  toast('题库数据已清空，AI 设置已保留', 'success', 3000)
}

onMounted(() => {
  void loadStorageInfo()
})
</script>

<template>
  <div class="view settings-view">
    <div class="settings-subnav">
      <button
        type="button"
        class="subnav-tab"
        :class="{ active: settingsTab === 'general' }"
        @click="settingsTab = 'general'"
      >
        <Sliders :size="14" />
        <span>模型与同步配置</span>
        <span v-if="aiProfiles.length > 1" class="subnav-badge">{{ aiProfiles.length }} 个模型</span>
      </button>
      <button
        type="button"
        class="subnav-tab"
        :class="{ active: settingsTab === 'prompts' }"
        @click="settingsTab = 'prompts'"
      >
        <MessageSquareCode :size="14" />
        <span>AI 提示词配置</span>
        <span v-if="customizedPromptCount" class="subnav-badge">{{ customizedPromptCount }} 已自定义</span>
      </button>
      <div class="toolbar-spacer" />
      <span class="hint">可保存多个大模型配置随时切换，也可自定义每个 AI 功能的提示词</span>
    </div>

    <AiPromptsPanel v-if="settingsTab === 'prompts'" />

    <div v-else class="workspace settings-page">
      <div class="settings-grid">
        <div>
          <div class="card card-pad" style="margin-bottom: 16px">
            <div class="section-title" style="justify-content: space-between; width: 100%">
              <span style="display: inline-flex; align-items: center; gap: 6px">
                <Sparkles :size="16" style="color: var(--accent)" /> AI 模型配置档案
              </span>
              <div style="display: flex; gap: 6px">
                <button type="button" class="btn btn-sm" @click="startNewProfile">
                  <Plus :size="13" /> 新建配置
                </button>
                <button type="button" class="btn btn-ghost btn-sm" title="复制当前配置为新档案" @click="duplicateCurrentProfile">
                  <Copy :size="12" /> 复制
                </button>
              </div>
            </div>
            <div class="hint" style="margin-bottom: 10px">
              可保存多个云端或本地模型配置（各记各的密钥与地址），点击卡片即可一键切换，不用重复输入 API Key。
            </div>

            <div class="profile-list">
              <div
                v-for="item in aiProfiles"
                :key="item.id"
                class="profile-chip"
                :class="{ active: item.id === activeProfileId && editingProfileId === item.id }"
                @click="pickProfile(item)"
              >
                <div class="profile-chip-main">
                  <div class="profile-chip-name">
                    <Check v-if="item.id === activeProfileId" :size="12" style="color: var(--accent); flex-shrink: 0" />
                    <span>{{ item.name }}</span>
                  </div>
                  <div class="profile-chip-sub">
                    {{ item.config.model || item.config.visionModel || item.config.baseUrl || '未填模型' }}
                  </div>
                </div>
                <button
                  v-if="aiProfiles.length > 1"
                  type="button"
                  class="profile-del"
                  title="删除该配置"
                  @click.stop="removeProfile(item)"
                >
                  <Trash2 :size="12" />
                </button>
              </div>
              <div
                v-if="!aiProfiles.some((item) => item.id === editingProfileId)"
                class="profile-chip active is-draft"
              >
                <div class="profile-chip-main">
                  <div class="profile-chip-name">{{ profileName.trim() || '新建配置（未保存）' }}</div>
                  <div class="profile-chip-sub">点击下方「保存并启用」加入列表</div>
                </div>
              </div>
            </div>

            <div class="divider" />

            <div class="field">
              <label class="label">配置名称</label>
              <input
                v-model="profileName"
                class="input"
                placeholder="例如：硅基流动 · 识图 / 本地 Ollama / DeepSeek 日常"
              />
            </div>

            <div class="field">
              <label class="label">服务商</label>
              <div class="segmented" style="width: 100%">
                <button
                  v-for="item in providerOptions"
                  :key="item.key"
                  style="flex: 1"
                  :class="{ active: ai.provider === item.key }"
                  @click="ai.provider = item.key; onProviderChange()"
                >
                  {{ item.label }}
                </button>
              </div>
              <div class="hint" style="margin-top: 6px">{{ providerHint }}</div>
            </div>

            <div class="field">
              <label class="label">接口地址 Base URL</label>
              <input v-model="ai.baseUrl" class="input" placeholder="https://api.siliconflow.cn/v1 或 http://127.0.0.1:11434/v1" spellcheck="false" />
              <div v-if="ai.provider === 'custom'" style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 6px">
                <span class="hint">常用本地地址：</span>
                <button
                  v-for="item in localUrlPresets"
                  :key="item.url"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  style="height: 24px; padding: 0 8px; font-size: 11px"
                  @click="applyLocalPreset(item.url)"
                >
                  {{ item.label }}
                </button>
              </div>
            </div>

            <div class="field">
              <label class="label">模型</label>
              <div style="display: flex; gap: 6px">
                <input v-model="ai.model" class="input" placeholder="如 deepseek-ai/DeepSeek-V3" spellcheck="false" style="flex: 1" />
                <button class="btn btn-sm" :disabled="loadingModels" @click="fetchModels">
                  <Loader2 v-if="loadingModels" :size="13" class="spin" />
                  <RefreshCw v-else :size="13" /> 拉取列表
                </button>
              </div>
              <select
                v-if="modelOptions.length"
                class="select"
                style="margin-top: 6px"
                :value="ai.model"
                @change="onModelSelect"
              >
                <option value="">从列表选择（共 {{ modelOptions.length }} 个）</option>
                <option v-for="m in modelOptions" :key="m.id" :value="m.id">
                  {{ m.id }}{{ m.vision ? ' · 视觉' : '' }}
                </option>
              </select>
              <div class="hint" style="margin-top: 4px">
                硅基流动需要填完整模型 ID；带「视觉」的可用于识图。只做题目识别时可以留空（识别优先用下面的视觉模型），
                但知识点推荐、题目理解、学情报告仍需要这里的对话模型。
              </div>
            </div>

            <div class="field">
              <label class="label">视觉模型（识图用）</label>
              <input v-model="ai.visionModel" class="input" placeholder="如 Qwen/Qwen2.5-VL-72B-Instruct；留空则使用上面的模型" spellcheck="false" />
              <div class="hint" style="margin-top: 4px">
                结构化识别与答案识别要填「指令型」视觉模型（能按提示返回 JSON，如 Qwen2.5-VL、Qwen3-VL、GLM-4.5V）。
                DeepSeek-OCR 这类纯 OCR 模型只输出 Markdown，不能用于结构化识别。留空时沿用对话模型。
              </div>
            </div>

            <div class="row-3">
              <div class="field">
                <label class="label">温度 · {{ ai.temperature.toFixed(2) }}</label>
                <input v-model.number="ai.temperature" type="range" min="0" max="1" step="0.05" style="width: 100%; accent-color: var(--accent); margin-top: 8px" />
              </div>
              <div class="field">
                <label class="label">最大回复 tokens</label>
                <input v-model.number="ai.maxTokens" type="number" class="input" min="256" max="16384" step="256" />
                <div class="hint" style="margin-top: 4px">长解析建议 2048 以上</div>
              </div>
              <div class="field">
                <label class="label">超时（秒）</label>
                <input
                  :value="Math.round(ai.timeoutMs / 1000)"
                  type="number"
                  class="input"
                  min="10"
                  max="300"
                  @input="onTimeoutInput"
                />
                <div class="hint" style="margin-top: 4px">识图较慢时可调大</div>
              </div>
            </div>

            <div class="field">
              <label class="label">API 密钥（可选）</label>
              <div style="position: relative">
                <input
                  v-model="ai.apiKey"
                  class="input"
                  :type="showKey ? 'text' : 'password'"
                  placeholder="sk-…（本地模型无需密钥可留空）"
                  spellcheck="false"
                  style="padding-right: 36px; font-family: ui-monospace, monospace"
                />
                <button class="key-toggle" @click="showKey = !showKey">
                  <EyeOff v-if="showKey" :size="15" />
                  <Eye v-else :size="15" />
                </button>
              </div>
              <div class="hint" style="margin-top: 4px">
                有密钥就填，留空则不校验也不发送 Authorization 请求头（适配 Ollama / LM Studio / vLLM 等本地模型）。
              </div>
            </div>

            <div style="display: flex; gap: 8px; margin-top: 16px">
              <button class="btn btn-primary" :disabled="saving" @click="saveAll">
                <Loader2 v-if="saving" :size="14" class="spin" />
                <Save v-else :size="14" /> 保存并启用
              </button>
              <button class="btn" :disabled="testing" @click="runTest">
                <Loader2 v-if="testing" :size="14" class="spin" />
                <PlugZap v-else :size="14" /> 测试连接
              </button>
            </div>
          </div>

          <div class="card card-pad">
            <div class="section-title"><CloudUpload :size="16" style="color: var(--accent)" /> WebDAV 同步</div>
            <div class="hint" style="margin-bottom: 14px">
              同步到你自己的 WebDAV 目录（坚果云、Nextcloud、群晖、自建 NAS 都行）。点「立即同步」即可完成一次往返：
              先拉取远端快照，与本机逐行合并，再把合并结果写回并上传。云端已经是同一份数据时会跳过上传；
              若远端文件损坏（提示不是合法 JSON），用右下角「用本地覆盖云端」重建。
            </div>

            <div class="field">
              <label class="label">服务器地址</label>
              <input v-model="dav.url" class="input" placeholder="https://dav.example.com/dav/cuoti" spellcheck="false" />
              <div v-if="formCheck.error" class="hint" style="margin-top: 4px; color: var(--danger)">{{ formCheck.error }}</div>
              <div v-else-if="formCheck.warning" class="hint" style="margin-top: 4px; color: var(--warning, #b45309)">{{ formCheck.warning }}</div>
              <div v-else class="hint" style="margin-top: 4px">填到「目录」这一级，目录需已在服务器上创建；不写协议时默认 https。</div>
            </div>

            <div class="row-2">
              <div class="field">
                <label class="label">用户名</label>
                <input v-model="dav.username" class="input" placeholder="账号 / 邮箱" spellcheck="false" />
              </div>
              <div class="field">
                <label class="label">密码 / 应用密码</label>
                <div style="position: relative">
                  <input
                    v-model="dav.password"
                    class="input"
                    :type="showDavPassword ? 'text' : 'password'"
                    placeholder="••••••••"
                    spellcheck="false"
                    style="padding-right: 36px"
                  />
                  <button class="key-toggle" @click="showDavPassword = !showDavPassword">
                    <EyeOff v-if="showDavPassword" :size="15" />
                    <Eye v-else :size="15" />
                  </button>
                </div>
              </div>
            </div>

            <div class="row-2">
              <div class="field">
                <label class="label">快照文件名</label>
                <input v-model="dav.remotePath" class="input" :placeholder="DEFAULT_REMOTE_PATH" spellcheck="false" />
                <div class="hint" style="margin-top: 4px">两台设备请填同一个文件名</div>
              </div>
              <div class="field">
                <label class="label">请求超时</label>
                <select v-model.number="dav.timeoutMs" class="select">
                  <option v-for="ms in SYNC_TIMEOUT_OPTIONS" :key="ms" :value="ms">{{ ms / 1000 }} 秒</option>
                </select>
                <div class="hint" style="margin-top: 4px">题库含题目图片、每次要整份上传；上行慢或云盘慢时调到 120 秒</div>
              </div>
            </div>

            <div class="row-2">
              <div class="field">
                <label class="label">自签名证书</label>
                <label class="dav-check">
                  <input v-model="dav.insecure" type="checkbox" />
                  <span>忽略证书校验</span>
                </label>
                <div class="hint" style="margin-top: 4px">仅私有 NAS 自签名时勾选，会降低传输安全性</div>
              </div>
            </div>

            <div class="dav-scope">
              <div><strong>同步范围</strong>：学员、知识点、试卷、错题（含题目图片）、导出重做单与掌握度登记记录。</div>
              <div><strong>不上传</strong>：原始试卷 PDF/Word（可重新导入）、AI 密钥、WebDAV 密码（只存本机）。</div>
            </div>

            <div v-if="syncState.running" class="dav-status">
              <div class="dav-status-head">
                <Loader2 :size="14" class="spin" /> {{ syncState.message || '同步中…' }}
              </div>
              <div class="dav-bar"><span :style="{ width: Math.max(4, syncState.percent) + '%' }" /></div>
            </div>
            <div v-else-if="syncState.stage === 'failed'" class="dav-status is-error">
              <div class="dav-status-head"><CircleAlert :size="14" /> {{ syncState.error }}</div>
              <div class="hint" style="margin-top: 4px">{{ syncState.errorHint }}</div>
            </div>
            <div v-else-if="davLastAt" class="dav-status is-ok">
              <div class="dav-status-head"><CircleCheck :size="14" /> 上次同步 {{ davLastAt }}</div>
              <div class="hint" style="margin-top: 4px">{{ syncState.lastSummary || '已与远端一致' }}</div>
            </div>

            <div v-if="syncState.conflicts.length" class="dav-conflicts">
              <div class="dav-conflicts-head"><ShieldAlert :size="13" /> {{ syncState.conflicts.length }} 条冲突，已按下述方式保留</div>
              <div v-for="item in syncState.conflicts.slice(0, 4)" :key="item.store + item.uid" class="dav-conflict-row">
                <span class="dav-conflict-store">{{ storeLabel(item.store) }}</span>
                <span class="dav-conflict-label">{{ item.label }}</span>
                <span class="dav-conflict-act">{{ item.resolution === 'local-wins' ? '保留本地' : '恢复远端' }}</span>
              </div>
              <div v-if="syncState.conflicts.length > 4" class="hint" style="margin-top: 4px">
                还有 {{ syncState.conflicts.length - 4 }} 条，完整清单见同步报告
              </div>
            </div>

            <div style="display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; align-items: center">
              <button class="btn btn-primary" :disabled="syncState.running || savingDav || !formCheck.ok" @click="syncNow()">
                <Loader2 v-if="syncState.running" :size="14" class="spin" />
                <CloudUpload v-else :size="14" /> 立即同步
              </button>
              <button class="btn" :disabled="syncState.running || !formCheck.ok" @click="testDav">
                <PlugZap :size="14" /> 测试连接
              </button>
              <button class="btn" :disabled="savingDav || syncState.running || !formCheck.ok" @click="saveDav">
                <Save :size="14" /> 保存配置
              </button>
              <button class="btn btn-ghost btn-sm" style="margin-left: auto" :disabled="syncState.running" @click="confirmOverwrite = true">
                用本地覆盖云端…
              </button>
            </div>
          </div>
        </div>

        <div>
          <div class="card card-pad" style="margin-bottom: 16px">
            <div class="section-title"><ListOrdered :size="16" style="color: var(--accent)" /> 导出默认题型顺序</div>
            <div class="hint" style="margin-bottom: 10px; line-height: 1.7">
              「导出」页选择「按题型分组」时按此顺序排列，同题型内保持原顺序。点箭头调整后保存，之后的导出立即沿用；
              未自定义时使用系统默认：{{ DEFAULT_EXPORT_TYPE_ORDER.join(' → ') }}。
            </div>
            <div class="type-order-list">
              <div v-for="(type, index) in typeOrderDraft" :key="type" class="type-order-item">
                <span class="type-order-index">{{ index + 1 }}</span>
                <span class="type-order-name">{{ type }}</span>
                <button
                  type="button"
                  class="btn btn-ghost btn-icon type-order-btn"
                  :disabled="index === 0"
                  title="上移"
                  @click="moveTypeOrder(index, -1)"
                >
                  <ChevronUp :size="14" />
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-icon type-order-btn"
                  :disabled="index === typeOrderDraft.length - 1"
                  title="下移"
                  @click="moveTypeOrder(index, 1)"
                >
                  <ChevronDown :size="14" />
                </button>
              </div>
            </div>
            <div class="type-order-actions">
              <button class="btn btn-primary btn-sm" :disabled="!typeOrderDirty || savingTypeOrder" @click="saveTypeOrder">
                <Loader2 v-if="savingTypeOrder" :size="13" class="spin" />
                <Save v-else :size="13" /> 保存为默认顺序
              </button>
              <button class="btn btn-sm" :disabled="typeOrderIsDefault" @click="resetTypeOrder">恢复系统默认</button>
              <span v-if="typeOrderDirty" class="hint">有未保存的调整</span>
              <span v-else-if="typeOrderIsDefault" class="hint">当前为系统默认顺序</span>
              <span v-else class="hint">当前为已保存的自定义顺序</span>
            </div>
          </div>

          <div class="card card-pad" style="margin-bottom: 16px">
            <div class="section-title"><Database :size="16" style="color: var(--accent)" /> 本地数据</div>
            <div class="stat-grid">
              <div class="stat">
                <div class="stat-value">{{ state.students.length }}</div>
                <div class="stat-label">名学员</div>
              </div>
              <div class="stat">
                <div class="stat-value">{{ state.papers.length }}</div>
                <div class="stat-label">份试卷</div>
              </div>
              <div class="stat">
                <div class="stat-value">{{ state.questions.length }}</div>
                <div class="stat-label">道错题</div>
              </div>
              <div class="stat">
                <div class="stat-value">{{ state.sessions.filter((s) => s.status === 'done').length }}</div>
                <div class="stat-label">份已登记重做单</div>
              </div>
            </div>
            <div v-if="desktop" class="hint" style="margin-top: 10px">
              数据保存在单个 SQLite 文件（cuoti.db）中，不上传云端。备份或迁移时复制该文件即可。
            </div>
            <div class="divider" />
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px">
              <div>
                <div style="font-size: 12.5px; font-weight: 600">数据存放目录</div>
                <div class="hint" style="margin-top: 2px">题库、原始试卷文件与设置都保存在这里</div>
              </div>
              <div v-if="desktop" style="display: flex; gap: 6px">
                <button class="btn btn-sm" @click="openStorageDir"><FolderOpen :size="13" /> 打开目录</button>
                <button class="btn btn-sm" @click="pickStorageDir">更改位置</button>
              </div>
            </div>
            <div class="dir-box">{{ dataDir || '—' }}</div>
            <div class="divider" />
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px">
              <div>
                <div style="font-size: 12.5px; font-weight: 600">清空题库数据</div>
                <div class="hint" style="margin-top: 2px">删除全部试卷，题目和知识点（谨慎使用）</div>
              </div>
              <button class="btn btn-danger btn-sm" :disabled="!state.questions.length && !state.papers.length && !state.knowledge.length" @click="confirmClear = true">
                <Trash2 :size="13" /> 清空
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <AppModal v-if="pendingDir" title="更改数据存放位置？" @close="pendingDir = ''">
      <template #description>切换后会重新加载该目录中的题库数据。</template>
      <div class="hint" style="line-height: 1.8">
        新目录：<strong style="word-break: break-all">{{ pendingDir }}</strong><br />
        若新目录为空，当前题库与设置会复制过去；若已有知题数据，则切换并加载该目录，原目录数据保留。
      </div>
      <template #actions>
        <button class="btn" :disabled="applyingDir" @click="pendingDir = ''">取消</button>
        <button class="btn btn-primary" :disabled="applyingDir" @click="applyDirChange">
          <Loader2 v-if="applyingDir" :size="14" class="spin" />
          {{ applyingDir ? '正在切换…' : '确认切换' }}
        </button>
      </template>
    </AppModal>

    <AppModal v-if="confirmOverwrite" title="用本地数据覆盖云端？" @close="confirmOverwrite = false">
      <template #description>这一步不做合并，远端快照会被本机数据整体替换。</template>
      <div class="hint" style="line-height: 1.8">
        适用于「第一次建立基线」或「远端数据已损坏」：上传 {{ state.students.length }} 名学员、{{ state.questions.length }} 道错题。
        若另一台设备还有未同步的改动，那些改动会丢失。
      </div>
      <template #actions>
        <button class="btn" :disabled="syncState.running" @click="confirmOverwrite = false">取消</button>
        <button class="btn btn-primary" :disabled="syncState.running" @click="syncNow(true)">
          <Loader2 v-if="syncState.running" :size="14" class="spin" />
          {{ syncState.running ? '正在上传…' : '确认覆盖' }}
        </button>
      </template>
    </AppModal>

    <AppModal v-if="confirmClear" title="清空全部题库数据？" @close="confirmClear = false">
      <template #description>此操作不可撤销，请确认已备份需要的题目和知识点。</template>
      <div class="hint">
        将删除 {{ state.papers.length }} 份试卷、{{ state.questions.length }} 道题目、{{ state.knowledge.length }} 个知识点及原始试卷文件缓存，AI 设置会保留。
      </div>
      <template #actions>
        <button class="btn" @click="confirmClear = false">取消</button>
        <button class="btn btn-danger" @click="clearAllData"><Trash2 :size="14" /> 确认清空</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped src="./SettingsView.css"></style>