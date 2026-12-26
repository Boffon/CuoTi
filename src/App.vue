<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { BarChart3, Check, ChevronDown, CloudUpload, FileDown, FilePlus2, Library, Loader2, Scissors, Settings, Sparkles, Users } from 'lucide-vue-next'
import { isTauri } from '@tauri-apps/api/core'
import ToastHost from './components/ToastHost.vue'
import StudentsView from './views/StudentsView.vue'
import ImportView from './views/ImportView.vue'
import CutView from './views/CutView.vue'
import BankView from './views/BankView.vue'
import StatsView from './views/StatsView.vue'
import ExportView from './views/ExportView.vue'
import SettingsView from './views/SettingsView.vue'
import {
  initStore,
  normalizeAiProfiles,
  PENDING_ANSWER_FLAG,
  runWebdavSync,
  setActiveStudent,
  state,
  switchAiProfile,
  syncState,
  ui,
  webdavConfigured,
  type ViewKey
} from './store'
import { changeDataDir, getStorageState } from './utils/storage'
import { toast } from './composables/toast'
import { subjectName } from './utils/label'
import type { Student } from './types'
import logoUrl from './assets/logo.png'

const desktop = isTauri()
/** 当前软件版本号：构建时从 package.json 注入 */
const appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''
const bootError = ref('')
const views = {
  students: StudentsView,
  import: ImportView,
  cut: CutView,
  bank: BankView,
  export: ExportView,
  stats: StatsView,
  settings: SettingsView
}

const navItems: { key: ViewKey; label: string; icon: typeof FilePlus2 }[] = [
  { key: 'students', label: '学员', icon: Users },
  { key: 'import', label: '录入', icon: FilePlus2 },
  { key: 'cut', label: '切割', icon: Scissors },
  { key: 'bank', label: '错题本', icon: Library },
  { key: 'export', label: '导出与登记', icon: FileDown },
  { key: 'stats', label: '统计', icon: BarChart3 }
]

const activePaper = computed(() => state.papers.find((p) => p.id === ui.activePaperId))
const activeStudent = computed(() => state.students.find((s) => s.id === ui.activeStudentId))

/** 侧栏学员卡的下拉：可直接切换当前学员，不必绕到学员页 */
const studentMenuOpen = ref(false)
const selectableStudents = computed(() => state.students.filter((s) => !s.archived))

/** 顶栏 AI 模型快捷切换器：配置了多个模型档案时可直接一键切换 */
const aiMenuOpen = ref(false)
const aiProfiles = computed(() => normalizeAiProfiles(state.settings).aiProfiles)
const activeAiProfile = computed(() => {
  const { aiProfiles: list, activeAiProfileId } = normalizeAiProfiles(state.settings)
  return list.find((item) => item.id === activeAiProfileId) ?? list[0]
})

async function pickAiProfile(id: string) {
  aiMenuOpen.value = false
  if (id === activeAiProfile.value?.id) return
  const picked = await switchAiProfile(id)
  if (picked) toast(`已切换 AI 模型：「${picked.name}」`, 'success', 2200)
}

function pickStudent(student: Student) {
  studentMenuOpen.value = false
  if (student.id === ui.activeStudentId) return
  void setActiveStudent(student.id).then(() => {
    // 切割页若还停在其他学员的卷上，一并切到这位学员最近的卷，避免上下文错位
    if (ui.activePaperId != null) {
      const current = state.papers.find((p) => p.id === ui.activePaperId)
      if (current?.student_id !== student.id) {
        ui.activePaperId = state.papers.find((p) => p.student_id === student.id)?.id ?? null
      }
    }
    toast(`已切换到「${student.name}」`, 'success', 2400)
  })
}

/** 当前学员名下的题（统计口径统一在这里） */
const scopedQuestions = computed(() =>
  ui.activeStudentId == null ? state.questions : state.questions.filter((q) => q.student_id === ui.activeStudentId)
)
/** 待攻克（未掌握 + 半懂） */
const unmasteredCount = computed(() => scopedQuestions.value.filter((q) => q.mastery === 0).length)
const halfCount = computed(() => scopedQuestions.value.filter((q) => q.mastery === 1).length)
const pendingCount = computed(() => unmasteredCount.value + halfCount.value)
/** 当前学员待登记的导出重做单数量 */
const pendingCheckinCount = computed(
  () =>
    state.sessions.filter(
      (s) =>
        s.mode === 'export' &&
        s.status === 'ongoing' &&
        (ui.activeStudentId == null || s.student_id === ui.activeStudentId)
    ).length
)

/** 配置过 WebDAV 才在顶栏露出同步入口，避免给没用同步的人增加噪音 */
const canSync = computed(() => webdavConfigured())

const topbar = computed<{ title: string; subtitle: string }>(() => {
  const who = activeStudent.value?.name ? `${activeStudent.value.name} · ` : ''
  switch (ui.view) {
    case 'students':
      return { title: '学员', subtitle: `共 ${state.students.length} 名学员 · 每人一本独立错题本` }
    case 'import':
      return { title: '录入作业 / 试卷', subtitle: `导入 PDF 或 Word，切割出的错题自动归到${who || '当前学员'}` }
    case 'cut':
      return {
        title: activePaper.value?.title || '题目切割',
        subtitle: activePaper.value
          ? `${subjectName(activePaper.value.subject)} · ${activePaper.value.grade} · 共 ${activePaper.value.page_count} 页 · 已切 ${state.questions.filter((q) => q.paper_id === activePaper.value!.id).length} 题`
          : '请先导入一份 PDF 或 Word 试卷'
      }
    case 'bank':
      return {
        title: '错题本',
        subtitle: `${scopedQuestions.value.length} 道错题 · 待攻克 ${pendingCount.value} 题（未掌握 ${unmasteredCount.value} / 半懂 ${halfCount.value}）`
      }
    case 'export':
      return {
        title: '导出与掌握度登记',
        subtitle: pendingCheckinCount.value
          ? `当前有 ${pendingCheckinCount.value} 份待登记重做单 · 已选导出 ${ui.exportIds.length} 题`
          : ui.exportIds.length
            ? `已选择 ${ui.exportIds.length} 道题 · 默认导出 Word`
            : '手动勾选或一键导出未掌握与半懂错题，学生做完后按题号登记掌握情况'
      }
    case 'stats':
      return {
        title: '学情统计',
        subtitle: `${who || '全部学员'}错题 ${scopedQuestions.value.length} 道 · 待攻克 ${pendingCount.value} 题`
      }
    case 'settings':
      return { title: '设置', subtitle: '配置 AI 接口、同步与本地数据' }
  }
})

function badgeFor(key: ViewKey): number | string | null {
  if (key === 'bank') return scopedQuestions.value.length || null
  if (key === 'export') return pendingCheckinCount.value || ui.exportIds.length || null
  if (key === 'cut') return state.papers.length || null
  return null
}

function go(key: ViewKey) {
  if (key === 'cut' && !ui.activePaperId) {
    ui.activePaperId = state.papers[0]?.id ?? null
  }
  ui.view = key
}

onMounted(async () => {
  try {
    if (desktop) {
      const storage = await getStorageState()
      if (!storage.configured) await changeDataDir(storage.defaultDir)
    }
    await initStore()
    if (sessionStorage.getItem(PENDING_ANSWER_FLAG) && !ui.pendingAnswers.length) {
      sessionStorage.removeItem(PENDING_ANSWER_FLAG)
      toast('答案区域信息已丢失（页面刷新或数据重置），请回到「切割」重新框选', 'warning', 6000)
    }
  } catch (error) {
    bootError.value = (error as Error).message || '数据库初始化失败'
    toast('本地数据库初始化失败：' + bootError.value, 'error')
  }
})
</script>

<template>
  <div v-if="!state.ready" class="boot-screen">
    <img class="brand-mark" :src="logoUrl" alt="知错" style="width: 46px; height: 46px" />
    <div>
      <div style="font-size: 16px; font-weight: 650">知错 · 一对一错题本</div>
      <div class="hint" style="margin-top: 4px">{{ bootError || '正在加载本地题库…' }}</div>
    </div>
  </div>

  <div v-else class="app-shell">
    <aside class="sidebar">
      <div class="brand">
        <img class="brand-mark" :src="logoUrl" alt="知错" />
        <div class="brand-text">
          <div class="brand-name">
            <span>知错</span>
            <span v-if="appVersion" class="brand-version" :title="`当前版本 v${appVersion}`">v{{ appVersion }}</span>
          </div>
          <div class="brand-sub">一对一错题本</div>
        </div>
      </div>

      <div v-if="activeStudent" class="student-picker">
        <button
          class="student-chip"
          :title="`当前学员：${activeStudent.name}（点击切换）`"
          @click="studentMenuOpen = !studentMenuOpen"
        >
          <span class="student-chip-avatar">{{ activeStudent.name.slice(0, 1) }}</span>
          <span class="student-chip-name">{{ activeStudent.name }}</span>
          <span class="student-chip-grade">{{ activeStudent.grade }}</span>
          <ChevronDown :size="12" class="student-chip-caret" />
        </button>
        <template v-if="studentMenuOpen">
          <div class="student-menu-mask" @click="studentMenuOpen = false" />
          <div class="student-menu">
            <div class="student-menu-title">切换学员</div>
            <button
              v-for="s in selectableStudents"
              :key="s.id"
              class="student-menu-item"
              :class="{ active: s.id === ui.activeStudentId }"
              @click="pickStudent(s)"
            >
              <span class="student-menu-avatar">{{ s.name.slice(0, 1) }}</span>
              <span class="student-menu-name">{{ s.name }}</span>
              <span class="student-menu-grade">{{ s.grade }}</span>
              <Check v-if="s.id === ui.activeStudentId" :size="12" />
            </button>
            <div v-if="!selectableStudents.length" class="student-menu-empty">还没有学员，先到「学员」页新建</div>
            <button class="student-menu-foot" @click="studentMenuOpen = false; ui.view = 'students'">管理学员…</button>
          </div>
        </template>
      </div>

      <div class="nav-section-label">工作台</div>
      <nav>
        <button
          v-for="item in navItems"
          :key="item.key"
          class="nav-item"
          :class="{ active: ui.view === item.key }"
          @click="go(item.key)"
        >
          <component :is="item.icon" :size="17" />
          <span>{{ item.label }}</span>
          <span v-if="badgeFor(item.key)" class="nav-badge">{{ badgeFor(item.key) }}</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <button class="nav-item" :class="{ active: ui.view === 'settings' }" @click="go('settings')">
          <Settings :size="17" />
          <span>设置</span>
        </button>
      </div>
    </aside>

    <div class="main-area">
      <header class="topbar">
        <div>
          <div class="topbar-title">{{ topbar.title }}</div>
          <div class="topbar-sub">{{ topbar.subtitle }}</div>
        </div>
        <div class="topbar-actions">
          <div v-if="aiProfiles.length > 1 && activeAiProfile" class="ai-switcher">
            <button
              class="btn btn-ghost btn-sm ai-switcher-btn"
              :title="`当前 AI 模型：${activeAiProfile.name}（点击快速切换）`"
              @click="aiMenuOpen = !aiMenuOpen"
            >
              <Sparkles :size="13" style="color: var(--accent)" />
              <span class="ai-switcher-name">{{ activeAiProfile.name }}</span>
              <ChevronDown :size="12" />
            </button>
            <template v-if="aiMenuOpen">
              <div class="student-menu-mask" @click="aiMenuOpen = false" />
              <div class="ai-menu">
                <div class="student-menu-title">切换 AI 模型</div>
                <button
                  v-for="p in aiProfiles"
                  :key="p.id"
                  class="student-menu-item"
                  :class="{ active: p.id === activeAiProfile.id }"
                  @click="pickAiProfile(p.id)"
                >
                  <div style="flex: 1; min-width: 0">
                    <div class="student-menu-name">{{ p.name }}</div>
                    <div class="ai-menu-sub">{{ p.config.model || p.config.visionModel || p.config.baseUrl || '未填模型' }}</div>
                  </div>
                  <Check v-if="p.id === activeAiProfile.id" :size="12" style="flex-shrink: 0" />
                </button>
                <button class="student-menu-foot" @click="aiMenuOpen = false; go('settings')">管理模型配置…</button>
              </div>
            </template>
          </div>
          <button
            v-if="canSync"
            class="btn btn-ghost btn-sm"
            :disabled="syncState.running"
            :title="syncState.running ? syncState.message : '同步到 WebDAV'"
            @click="runWebdavSync()"
          >
            <Loader2 v-if="syncState.running" :size="14" class="spin" />
            <CloudUpload v-else :size="14" />
            {{ syncState.running ? '同步中' : '同步' }}
          </button>
          <button v-if="ui.view !== 'import'" class="btn btn-ghost btn-sm" @click="go('import')">
            <FilePlus2 :size="14" /> 录入新试卷
          </button>
          <button v-if="ui.view === 'settings'" class="btn btn-ghost btn-sm" @click="go('bank')">
            <Library :size="14" /> 返回错题本
          </button>
        </div>
      </header>

      <component :is="views[ui.view]" />
    </div>
  </div>

  <ToastHost />
</template>

<style scoped>
.spin {
  animation: spin 0.8s linear infinite;
}
.boot-screen {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  color: var(--text-2);
}
.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 0 8px 12px;
}
.brand-text {
  min-width: 0;
}
.brand-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.2px;
  line-height: 1.2;
}
.brand-version {
  padding: 1px 5px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: #f4f5fb;
  color: var(--text-3);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0;
  line-height: 1.5;
  white-space: nowrap;
}
.brand-sub {
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 1px;
}
.student-picker {
  position: relative;
  margin: 0 10px 12px;
}
.student-chip {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 9px;
  background: #f6f7fc;
  border: 1px solid #edeff7;
  font-size: 12px;
  color: var(--text-2);
  overflow: hidden;
  cursor: pointer;
  text-align: left;
  transition: all 0.15s;
}
.student-chip:hover {
  background: #eef1fa;
  border-color: #dfe3f2;
}
.student-chip-caret {
  color: var(--text-3);
  flex-shrink: 0;
}
.student-menu-mask {
  position: fixed;
  inset: 0;
  z-index: 70;
}
.student-menu {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 5px);
  z-index: 71;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
  padding: 5px;
  max-height: 320px;
  overflow: auto;
}
.student-menu-title {
  font-size: 10.5px;
  color: var(--text-3);
  padding: 3px 8px 5px;
}
.student-menu-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 6px 8px;
  border-radius: 7px;
  background: transparent;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
  text-align: left;
}
.student-menu-item:hover {
  background: #f4f6fc;
}
.student-menu-item.active {
  background: #eef1ff;
  color: #4338ca;
}
.student-menu-avatar {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #e6ecff;
  color: #4f46e5;
  font-size: 10px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.student-menu-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.student-menu-grade {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-3);
}
.student-menu-empty {
  font-size: 11px;
  color: var(--text-3);
  padding: 8px;
}
.student-menu-foot {
  width: 100%;
  margin-top: 4px;
  padding: 6px 8px;
  border: none;
  border-top: 1px solid var(--border);
  border-radius: 0 0 6px 6px;
  background: transparent;
  font-size: 11.5px;
  color: var(--text-2);
  cursor: pointer;
  text-align: left;
}
.student-menu-foot:hover {
  color: #4338ca;
}
.student-chip-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #e6ecff;
  color: #4f46e5;
  font-size: 11px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.student-chip-name {
  font-weight: 600;
  color: var(--text);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.student-chip-grade {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-3);
  flex-shrink: 0;
}
.ai-switcher {
  position: relative;
}
.ai-switcher-btn {
  max-width: 190px;
}
.ai-switcher-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  width: 240px;
  z-index: 71;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
  padding: 5px;
  max-height: 320px;
  overflow: auto;
}
.ai-menu-sub {
  font-size: 10.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 1px;
}
</style>
