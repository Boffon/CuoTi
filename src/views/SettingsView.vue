<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  CalendarClock,
  CircleAlert,
  CircleCheck,
  CloudUpload,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  Loader2,
  PlugZap,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2
} from 'lucide-vue-next'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import AppModal from '../components/AppModal.vue'
import {
  defaultWebdav,
  reloadStore,
  runWebdavSync,
  saveSettings,
  saveWebdavConfig,
  state,
  syncState,
  testWebdavNow,
  ui,
  validateWebdavConfig
} from '../store'
import { DEFAULT_LESSON_INTERVAL_DAYS, DEFAULT_REVIEW_LESSON_STEPS } from '../types'
import { db } from '../db'
import { PROVIDER_PRESETS, listModels, testConnection } from '../utils/ai'
import { disposeAllSources } from '../utils/source'
import { changeDataDir, getStorageState, openDataDir } from '../utils/storage'
import { checkRemotePath, checkWebdavUrl, DEFAULT_REMOTE_PATH, SYNC_TIMEOUT_OPTIONS } from '../utils/webdav'
import { SYNC_STORE_LABELS } from '../utils/sync/types'
import { toast } from '../composables/toast'

const desktop = isTauri()
const ai = reactive({ ...state.settings.ai })
const showKey = ref(false)
const saving = ref(false)
const testing = ref(false)
const dataDir = ref('')
const pendingDir = ref('')
const applyingDir = ref(false)
const confirmClear = ref(false)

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
  if (store === 'settings') return '复习节奏'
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

/** 复习节奏：上课周期与课次阶梯 */
const rhythm = reactive({
  lessonIntervalDays: state.settings.lessonIntervalDays ?? DEFAULT_LESSON_INTERVAL_DAYS,
  steps: (state.settings.reviewLessonSteps ?? DEFAULT_REVIEW_LESSON_STEPS).join(',')
})
const savingRhythm = ref(false)

async function saveRhythm() {
  const steps = rhythm.steps
    .split(/[，,、\s]+/)
    .map((item) => Number(item))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b)
  const period = Math.round(Number(rhythm.lessonIntervalDays)) || DEFAULT_LESSON_INTERVAL_DAYS
  savingRhythm.value = true
  try {
    await saveSettings({
      lessonIntervalDays: Math.min(30, Math.max(1, period)),
      reviewLessonSteps: steps.length ? Array.from(new Set(steps)) : DEFAULT_REVIEW_LESSON_STEPS
    })
    rhythm.lessonIntervalDays = state.settings.lessonIntervalDays ?? DEFAULT_LESSON_INTERVAL_DAYS
    rhythm.steps = (state.settings.reviewLessonSteps ?? DEFAULT_REVIEW_LESSON_STEPS).join(',')
    toast('复习节奏已保存，之后的判定按新课次排程', 'success', 3200)
  } finally {
    savingRhythm.value = false
  }
}

const providerOptions: { key: 'deepseek' | 'qwen' | 'siliconflow' | 'custom'; label: string }[] = [
  { key: 'siliconflow', label: '硅基流动' },
  { key: 'deepseek', label: 'DeepSeek' },
  { key: 'qwen', label: '通义千问' },
  { key: 'custom', label: '自定义' }
]

const providerHint = computed(() => (ai.provider === 'custom' ? '任何 OpenAI 兼容接口都可以，填完整的 /v1 结尾地址。' : PROVIDER_PRESETS[ai.provider].hint))

const modelOptions = ref<{ id: string; label: string; vision: boolean }[]>([])
const loadingModels = ref(false)

function onProviderChange() {
  if (ai.provider === 'custom') return
  const preset = PROVIDER_PRESETS[ai.provider]
  ai.baseUrl = preset.baseUrl
  if (preset.model) ai.model = preset.model
  if (preset.visionModel) ai.visionModel = preset.visionModel
  modelOptions.value = []
}

/** 拉取模型列表，解决硅基流动「模型 ID 记不住」的问题 */
async function fetchModels() {
  if (!ai.apiKey.trim()) {
    toast('请先填写 API 密钥', 'warning')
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
    await saveSettings({ ai: { ...ai } })
    toast('设置已保存到本地', 'success')
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    saving.value = false
  }
}

async function runTest() {
  if (!ai.apiKey.trim()) {
    toast('请先填写 API 密钥', 'warning')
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
  <div class="view">
    <div class="workspace settings-page">
      <div class="settings-grid">
        <div>
          <div class="card card-pad" style="margin-bottom: 16px">
            <div class="section-title"><Sparkles :size="16" style="color: var(--accent)" /> AI 辅助接口</div>
            <div class="hint" style="margin-bottom: 14px">
              用于「答案生成」「知识点推荐」「题目理解」以及题目图片的结构化识别。接口采用 OpenAI 兼容格式，密钥只保存在本机数据库中。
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
              <input v-model="ai.baseUrl" class="input" placeholder="https://api.siliconflow.cn/v1" spellcheck="false" />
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
              <div class="hint" style="margin-top: 4px">硅基流动需要填完整模型 ID；带「视觉」的可用于识图。</div>
            </div>

            <div class="field">
              <label class="label">视觉模型（识图用）</label>
              <input v-model="ai.visionModel" class="input" placeholder="如 Qwen/Qwen2.5-VL-72B-Instruct；留空则使用上面的模型" spellcheck="false" />
              <div class="hint" style="margin-top: 4px">
                结构化识别与答案识别需要支持图片输入的模型。留空时沿用对话模型，若该模型不支持识图，识别时会给出提示。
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
              <label class="label">API 密钥</label>
              <div style="position: relative">
                <input
                  v-model="ai.apiKey"
                  class="input"
                  :type="showKey ? 'text' : 'password'"
                  placeholder="sk-…"
                  spellcheck="false"
                  style="padding-right: 36px; font-family: ui-monospace, monospace"
                />
                <button class="key-toggle" @click="showKey = !showKey">
                  <EyeOff v-if="showKey" :size="15" />
                  <Eye v-else :size="15" />
                </button>
              </div>
            </div>

            <div style="display: flex; gap: 8px; margin-top: 16px">
              <button class="btn btn-primary" :disabled="saving" @click="saveAll">
                <Loader2 v-if="saving" :size="14" class="spin" />
                <Save v-else :size="14" /> 保存设置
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
              <div><strong>同步范围</strong>：学员、知识点、试卷、错题（含题目图片）、练习与作答、复习节奏。</div>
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
            <div class="section-title"><CalendarClock :size="16" style="color: var(--accent)" /> 复习节奏</div>
            <div class="row-2">
              <div class="field">
                <label class="label">上课周期（天）</label>
                <input v-model.number="rhythm.lessonIntervalDays" type="number" min="1" max="30" class="input" />
                <div class="hint" style="margin-top: 4px">一对一每周一次课填 7</div>
              </div>
              <div class="field">
                <label class="label">复查阶梯（课次）</label>
                <input v-model="rhythm.steps" class="input" placeholder="1,2,4,8" spellcheck="false" />
                <div class="hint" style="margin-top: 4px">第 1/2/4/8 次课各复查一次，走完即结案</div>
              </div>
            </div>
            <div class="hint" style="margin-top: 10px; line-height: 1.7">
              答错一律排到下次课；答对按阶梯往后推。到期清单以学员的「下次上课日」为准，不再按天累计逾期。
            </div>
            <div style="display: flex; justify-content: flex-end; margin-top: 10px">
              <button class="btn btn-primary btn-sm" :disabled="savingRhythm" @click="saveRhythm">
                <Loader2 v-if="savingRhythm" :size="13" class="spin" />
                <Save v-else :size="13" /> 保存节奏
              </button>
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
                <div class="stat-label">次练习</div>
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

<style scoped>
.settings-page {
  overflow: auto;
}
.settings-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  max-width: 1180px;
  margin: 0 auto;
  align-items: start;
}
.key-toggle {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  border: 0;
  background: transparent;
  color: var(--text-3);
  padding: 4px;
  border-radius: 5px;
  display: grid;
  place-items: center;
}
.key-toggle:hover {
  background: #f2f4fa;
}
.dir-box {
  margin-top: 8px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  border-radius: 8px;
  font-family: ui-monospace, monospace;
  font-size: 11.5px;
  color: var(--text-2);
  line-height: 1.6;
  word-break: break-all;
}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.stat {
  background: #f8f9fd;
  border: 1px solid #eef0f6;
  border-radius: 9px;
  padding: 10px;
  text-align: center;
}
.stat-value {
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: -0.3px;
}
.stat-label {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 2px;
}
.spin {
  animation: spin 0.8s linear infinite;
}
.dav-check {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  font-size: 12.5px;
  color: var(--text-2);
  user-select: none;
}
.dav-check input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
.dav-scope {
  margin-top: 4px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.8;
  color: var(--text-2);
}
.dav-status {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid #dfe6fb;
  background: #f4f7ff;
  border-radius: 8px;
}
.dav-status.is-ok {
  border-color: #d8ecd9;
  background: #f3fbf4;
}
.dav-status.is-error {
  border-color: #f4dcd5;
  background: #fdf5f3;
}
.dav-status-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}
.dav-status.is-error .dav-status-head {
  color: var(--danger);
}
.dav-bar {
  margin-top: 8px;
  height: 5px;
  border-radius: 999px;
  background: #e4e9f7;
  overflow: hidden;
}
.dav-bar span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
  transition: width 0.35s ease;
}
.dav-conflicts {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px dashed #f0dfc2;
  background: #fffdf6;
  border-radius: 8px;
}
.dav-conflicts-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: #8a6320;
  margin-bottom: 6px;
}
.dav-conflict-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-2);
  padding: 2px 0;
}
.dav-conflict-store {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: #f2f4fa;
  color: var(--text-3);
}
.dav-conflict-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dav-conflict-act {
  flex: none;
  color: var(--text-3);
}
@media (max-width: 1100px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}
</style>
