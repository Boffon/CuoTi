<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Download,
  FileText,
  FileDown,
  GripVertical,
  Loader2,
  Package,
  Plus,
  Presentation,
  ScanLine,
  Search,
  Sparkles,
  X
} from 'lucide-vue-next'
import { exportQuestions, FORMAT_LABELS, type ExportFormat } from '../utils/exporters'
import { downloadBlob, normalizeImageScale } from '../utils/image'
import { blobToBase64 } from '../utils/base64'
import { writeFileAt } from '../utils/storage'
import { save } from '@tauri-apps/plugin-dialog'
import { isTauri } from '@tauri-apps/api/core'
import { createExportRecord, paperOf, pendingQuestionsOfStudent, state, ui, updateQuestion } from '../store'
import { hasContentDoc, recognizeQuestionLayout } from '../utils/layout'
import { hasAnswerContent } from '../utils/answer'
import { buildLayoutImage } from '../utils/layoutImage'
import { ensureQuestionImages } from '../utils/questionImages'
import { todayKey } from '../utils/practice'
import { toast } from '../composables/toast'
import AppModal from '../components/AppModal.vue'
import ExportCheckinPanel from '../components/ExportCheckinPanel.vue'
import ImageSizeControl from '../components/ImageSizeControl.vue'
import { normalizeExportTypeOrder, orderQuestions, shuffledIds, type QuestionOrderMode } from '../utils/questionOrder'
import type { ExportOptions, Question } from '../types'

/** 默认导出 Word（公式为原生 OMML，避免 PDF 偶发丢公式） */
const format = ref<ExportFormat>('docx')
const exporting = ref(false)
const exportingLabel = ref('')
const dragIndex = ref<number | null>(null)
const showLibrary = ref(false)
const libraryKeyword = ref('')
const missingOpen = ref(false)
const missingPreviewId = ref<number | null>(null)
const contentMissingOpen = ref(false)
const contentBusyId = ref<number | null>(null)
const contentGeneratingAll = ref(false)
const contentErrors = reactive<Record<number, string>>({})
const titleEdited = ref(false)
const subtitleEdited = ref(false)
/** 默认同时导出两份：一份纯试题（不含答案）、一份带答案；ZIP 素材包不适用 */
const exportTwoCopies = ref(true)
const twoCopiesActive = computed(() => exportTwoCopies.value && format.value !== 'zip')

/** 导出顺序：默认按题型分组（顺序取设置里的默认题型顺序，缺省为 单选 → 多选 → 填空 → 实验 → 计算 → …），也可切自定义、题目 ID、随机 */
const orderMode = ref<QuestionOrderMode>('type')
/** 默认题型顺序：用户在「设置 → 导出默认题型顺序」保存后立即生效；未自定义时用系统默认 */
const exportTypeOrder = computed(() => normalizeExportTypeOrder(state.settings.exportTypeOrder))
/** 随机顺序快照：只在进入随机或选择集变化时更新，避免界面与导出各随机一次 */
const randomIds = ref<number[]>([])
const ORDER_MODES: { key: QuestionOrderMode; label: string }[] = [
  { key: 'type', label: '按题型分组（默认）' },
  { key: 'custom', label: '自定义（拖拽排序）' },
  { key: 'id', label: '按题目 ID' },
  { key: 'random', label: '随机顺序' }
]

const options = reactive<ExportOptions>({
  title: '',
  subtitle: '',
  showAnswer: false,
  onePerPage: false,
  // 默认每题带题号（PDF / Word / PPT 均按题号输出；仍可在下方开关关闭）
  showNumber: true,
  pageSize: 'a4',
  margin: 18,
  scale: 1,
  fileName: '',
  contentMode: 'auto'
})

const formats: { key: ExportFormat; label: string; desc: string; icon: typeof FileText }[] = [
  { key: 'docx', label: FORMAT_LABELS.docx, desc: '默认推荐 · 文字可编辑，公式为 Word 原生公式', icon: FileDown },
  { key: 'pdf', label: FORMAT_LABELS.pdf, desc: '按题目文档重新排版，公式与图形清晰', icon: FileText },
  { key: 'pptx', label: FORMAT_LABELS.pptx, desc: '一题一页，按题目文档排版，适合投屏', icon: Presentation },
  { key: 'zip', label: FORMAT_LABELS.zip, desc: '全部题目原图 + 清单，便于归档', icon: Package }
]

/** 当前学员待攻克题目（未掌握 + 半懂） */
const pendingStudentQuestions = computed(() => pendingQuestionsOfStudent(ui.activeStudentId))
const pendingCheckinCount = computed(
  () =>
    state.sessions.filter(
      (s) =>
        s.mode === 'export' &&
        s.status === 'ongoing' &&
        (ui.activeStudentId == null || s.student_id === ui.activeStudentId)
    ).length
)
const exportRecordCount = computed(
  () =>
    state.sessions.filter(
      (s) => s.mode === 'export' && (ui.activeStudentId == null || s.student_id === ui.activeStudentId)
    ).length
)

/** 选择集（未排序）：所有勾选题目按录入/拖拽的原始顺序 */
const baseSelectedQuestions = computed(() =>
  ui.exportIds.map((id) => state.questions.find((q) => q.id === id)).filter((q): q is NonNullable<typeof q> => !!q)
)
const selectionKey = computed(() => ui.exportIds.join(','))

/** 随机顺序快照：保留已有序，新增项随机追加 */
function syncRandomOrder(shuffleAll = false): void {
  const valid = new Set(ui.exportIds)
  const kept = shuffleAll ? [] : randomIds.value.filter((id) => valid.has(id))
  const missing = ui.exportIds.filter((id) => !kept.includes(id))
  randomIds.value = [...kept, ...shuffledIds(missing)]
}

watch(orderMode, (mode) => {
  if (mode === 'random') syncRandomOrder(true)
})

watch(selectionKey, () => {
  if (orderMode.value === 'random') syncRandomOrder(false)
})

/**
 * 最终顺序：界面列表、拖拽位置与所有导出格式都读这一份。
 * 导出器接收的就是这个数组，因此不存在「界面显示一套、文件里另一套」。
 */
const selectedQuestions = computed(() =>
  orderQuestions(baseSelectedQuestions.value, orderMode.value, randomIds.value, exportTypeOrder.value)
)

const orderHint = computed(() => {
  switch (orderMode.value) {
    case 'id':
      return '按题目 ID 从小到大排列；题号、图片宽度与导出顺序都跟随列表。'
    case 'type':
      return `按题型分组，默认顺序：${exportTypeOrder.value.join(' → ')}；同题型内保持原顺序，可在「设置 → 导出默认题型顺序」调整。`
    case 'random':
      return '随机顺序已固定，界面与导出完全一致；可点「重新随机」再洗一次。'
    default:
      return '列表顺序就是导出顺序，拖动手柄或点上/下移即可调整。'
  }
})

/** 顶部展示前几题的最终顺序，便于快速确认 */
const orderPreview = computed(() => {
  const ids = selectedQuestions.value.map((q) => `#${q.id}`)
  return ids.length > 8 ? `${ids.slice(0, 8).join(' → ')} → …` : ids.join(' → ')
})

function setOrderMode(mode: QuestionOrderMode): void {
  orderMode.value = mode
}

function onOrderModeChange(event: Event): void {
  setOrderMode((event.target as HTMLSelectElement).value as QuestionOrderMode)
}

/** 手动调整顺序会切回自定义，保证拖出来的顺序能原样导出 */
function commitManualOrder(ids: number[]): void {
  orderMode.value = 'custom'
  ui.exportIds = ids
}

function refreshRandomOrder(): void {
  syncRandomOrder(true)
  toast('已重新随机排列，导出将使用当前顺序', 'success', 2200)
}

const libraryQuestions = computed(() => {
  const kw = libraryKeyword.value.trim().toLowerCase()
  return state.questions
    .filter((q) => !ui.exportIds.includes(q.id))
    .filter((q) => {
      if (!kw) return true
      return [q.text, q.knowledge.join(' '), paperOf(q)?.title ?? ''].join(' ').toLowerCase().includes(kw)
    })
    .slice(0, 80)
})

const missingQuestions = computed(() => selectedQuestions.value.filter((q) => !hasAnswerContent(q)))
const missingContentQuestions = computed(() => selectedQuestions.value.filter((q) => !hasContentDoc(q.content)))
/** 是否所有题都已有题目文档（用于文案提示，不影响「原图导出」是否可选） */
const allRecognized = computed(
  () => selectedQuestions.value.length > 0 && missingContentQuestions.value.length === 0
)
/** 「原图导出」模式：始终可选，与题目是否已识别无关 */
const forceImageMode = computed(() => options.contentMode === 'image')
/** 原图模式下每道有原图的题都能调宽度；自动模式下只有未识别的图片题可调 */
const imageQuestions = computed(() =>
  selectedQuestions.value.filter((q) => (forceImageMode.value ? !!q.image : !hasContentDoc(q.content)))
)
/** 原图模式下是否每题都有原图可导出（没有原图的题会退回排版内容） */
const noImageQuestions = computed(() =>
  forceImageMode.value ? selectedQuestions.value.filter((q) => !q.image) : []
)
const contentBusy = computed(() => contentBusyId.value != null || contentGeneratingAll.value)
const totalQuestions = computed(() => state.questions.length)

/** 图片宽度比例的待落盘队列：滑块拖动时先改内存保证实时反馈，停止后再写盘 */
const pendingScaleIds = new Set<number>()
let scaleTimer: ReturnType<typeof setTimeout> | undefined

function scheduleScaleSave(): void {
  if (scaleTimer) clearTimeout(scaleTimer)
  scaleTimer = setTimeout(() => {
    scaleTimer = undefined
    void flushScales()
  }, 350)
}

async function flushScales(): Promise<void> {
  if (scaleTimer) {
    clearTimeout(scaleTimer)
    scaleTimer = undefined
  }
  if (!pendingScaleIds.size) return
  const ids = Array.from(pendingScaleIds)
  pendingScaleIds.clear()
  for (const id of ids) {
    const question = state.questions.find((q) => q.id === id)
    if (!question) continue
    await updateQuestion(id, { image_scale: question.image_scale })
  }
}

function setScale(question: Question, value: number | null): void {
  const index = state.questions.findIndex((q) => q.id === question.id)
  if (index < 0) return
  state.questions[index].image_scale = normalizeImageScale(value) ?? undefined
  pendingScaleIds.add(question.id)
  scheduleScaleSave()
}

/** 批量把图片题设为统一宽度：value 为 null 表示恢复「自动」 */
function applyScaleToImageQuestions(value: number | null): void {
  const targets = imageQuestions.value
  if (!targets.length) {
    toast(
      forceImageMode.value
        ? '选中的题目都没有原图，无法调整图片宽度'
        : '选中的题目都已生成题目文档，导出时按排版内容显示，无需调整图片大小',
      'info',
      3200
    )
    return
  }
  for (const question of targets) {
    const index = state.questions.findIndex((q) => q.id === question.id)
    if (index < 0) continue
    state.questions[index].image_scale = normalizeImageScale(value) ?? undefined
    pendingScaleIds.add(question.id)
  }
  scheduleScaleSave()
  toast(
    value == null ? `已把 ${targets.length} 道图片题恢复为自动尺寸` : `已把 ${targets.length} 道图片题设为铺满内容宽度`,
    'success',
    2600
  )
}

const defaultTitle = computed(() => {
  if (!selectedQuestions.value.length) return ''
  const papers = new Set(selectedQuestions.value.map((q) => q.paper_id).filter((id) => id != null))
  if (papers.size === 1 && selectedQuestions.value.every((q) => q.paper_id != null)) {
    const paper = state.papers.find((p) => p.id === selectedQuestions.value[0]?.paper_id)
    if (paper?.title) return paper.title
  }
  const studentIds = new Set(selectedQuestions.value.map((q) => q.student_id).filter((id) => id != null))
  const studentName =
    studentIds.size === 1
      ? state.students.find((s) => s.id === Array.from(studentIds)[0])?.name
      : state.students.find((s) => s.id === ui.activeStudentId)?.name
  return studentName ? `${studentName} 错题巩固卷 ${todayKey()}` : `错题巩固卷 ${todayKey()}`
})

const defaultSubtitle = computed(() => {
  const papers = selectedQuestions.value.map((q) => paperOf(q)).filter(Boolean)
  const unique = Array.from(new Set(papers.map((p) => `${p!.subject} · ${p!.grade}`)))
  return unique.length === 1 ? unique[0] : ''
})

watch(
  defaultTitle,
  (value) => {
    if (!titleEdited.value) options.title = value
  },
  { immediate: true }
)

watch(
  defaultSubtitle,
  (value) => {
    if (!subtitleEdited.value) options.subtitle = value
  },
  { immediate: true }
)

function toggleAnswers() {
  // 两份模式下答案版由模式自动决定，这里不再切换
  if (twoCopiesActive.value) return
  options.showAnswer = !options.showAnswer
  if (options.showAnswer) openMissingAnswers()
}

function openMissingAnswers() {
  if (!missingQuestions.value.length) return
  missingOpen.value = true
}

function goToQuestion(question: Question) {
  missingOpen.value = false
  ui.pendingPaperId = question.id
  ui.activeQuestionId = question.id
  ui.view = 'bank'
}

function addQuestion(id: number) {
  if (!ui.exportIds.includes(id)) ui.exportIds = [...ui.exportIds, id]
}

function removeQuestion(id: number) {
  ui.exportIds = ui.exportIds.filter((x) => x !== id)
}

function addAll() {
  ui.exportIds = state.questions.map((q) => q.id)
  toast(`已添加全部 ${ui.exportIds.length} 道题目`, 'success', 1800)
}

function selectPending() {
  const list = pendingStudentQuestions.value
  if (!list.length) {
    toast('当前没有未掌握或半懂的错题', 'info', 2600)
    return
  }
  ui.exportIds = list.map((q) => q.id)
  toast(`已选中 ${list.length} 道待攻克错题（未掌握 + 半懂）`, 'success', 2200)
}

function clearAll() {
  ui.exportIds = []
}

function move(index: number, delta: number) {
  const ids = selectedQuestions.value.map((q) => q.id)
  const target = index + delta
  if (target < 0 || target >= ids.length) return
  const [item] = ids.splice(index, 1)
  ids.splice(target, 0, item)
  // 在按 ID/题型/随机模式下点上下移：以当前可见顺序为基准切回自定义，所见即所得
  commitManualOrder(ids)
}

function onDragStart(index: number) {
  dragIndex.value = index
}

function onDrop(index: number) {
  if (dragIndex.value == null || dragIndex.value === index) {
    dragIndex.value = null
    return
  }
  const ids = selectedQuestions.value.map((q) => q.id)
  const [item] = ids.splice(dragIndex.value, 1)
  ids.splice(index, 0, item)
  commitManualOrder(ids)
  dragIndex.value = null
}

async function doExport() {
  if (!selectedQuestions.value.length) {
    toast('请先选择需要导出的题目', 'warning')
    return
  }
  // 选了「原图导出」就不存在「缺题目文档」问题，直接导；自动模式才提示补识别
  if (format.value !== 'zip' && !forceImageMode.value && missingContentQuestions.value.length) {
    contentMissingOpen.value = true
    return
  }
  if (twoCopiesActive.value && missingQuestions.value.length) {
    toast(`${missingQuestions.value.length} 道题还没有参考答案，答案版会跳过这些题的答案`, 'warning', 4200)
  }
  await runExport(selectedQuestions.value)
}

async function runExport(list: Question[]) {
  exporting.value = true
  exportingLabel.value = '正在生成排版…'
  await flushScales()
  await ensureQuestionImages(list)
  try {
    const baseName = options.fileName || options.title || '试卷'
    const baseOptions: ExportOptions = {
      ...options,
      title: options.title || '试卷',
      fileName: baseName
    }
    // 默认导出两份：试题版不含答案，答案版附参考答案。ZIP 素材包按原设置导一份
    const variants = twoCopiesActive.value
      ? [
          { label: '试题版', suffix: '试题版', showAnswer: false },
          { label: '答案版', suffix: '答案版', showAnswer: true }
        ]
      : [{ label: '', suffix: '', showAnswer: options.showAnswer }]
    const savedFiles: string[] = []
    const warnings: string[] = []
    let recorded = false

    for (const variant of variants) {
      const finalOptions: ExportOptions = {
        ...baseOptions,
        showAnswer: variant.showAnswer,
        fileName: variant.suffix ? `${baseName}-${variant.suffix}` : baseName
      }
      exportingLabel.value = variant.label ? `正在生成${variant.label}…` : '正在生成排版…'
      await new Promise((resolve) => setTimeout(resolve, 60))
      const prefix = variant.label ? `${variant.label}：` : ''
      const result = await exportQuestions(format.value, list, finalOptions, ({ done, total }) => {
        exportingLabel.value = `${prefix}正在排版第 ${Math.min(done + 1, total)}/${total} 题…`
      })
      warnings.push(...result.warnings)

      let saved = false
      if (isTauri()) {
        exportingLabel.value = variant.label ? `请选择${variant.label}的保存位置…` : '请选择保存位置…'
        const ext = result.filename.split('.').pop()?.toLowerCase() || 'docx'
        const path = await save({
          defaultPath: result.filename,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
        })
        if (!path) break // 用户取消：终止后续导出（第一份就取消则两份都不导）
        exportingLabel.value = '正在写入文件…'
        await writeFileAt(path, await blobToBase64(result.blob))
        saved = true
        savedFiles.push(path)
      } else {
        exportingLabel.value = '正在写入文件…'
        downloadBlob(result.blob, result.filename)
        saved = true
        savedFiles.push(result.filename)
        // 两次下载间隔一点，降低浏览器拦截连续下载的概率
        if (variants.length > 1) await new Promise((resolve) => setTimeout(resolve, 300))
      }

      // 重做单只在第一份保存成功后创建一次
      if (saved && !recorded) {
        recorded = true
        const studentIds = new Set(list.map((q) => q.student_id).filter((id): id is number => id != null))
        const recordStudentId = studentIds.size === 1 ? Array.from(studentIds)[0] : ui.activeStudentId ?? null
        const record = await createExportRecord({
          questionIds: list.map((q) => q.id),
          title: finalOptions.title,
          studentId: recordStudentId,
          format: format.value
        })
        ui.practiceSessionId = record.id
      }
    }

    if (savedFiles.length === 2) {
      toast('已导出两份（试题版 + 答案版），已生成重做单，做完后可按题号登记掌握度', 'success', 5200)
    } else if (savedFiles.length === 1) {
      if (isTauri()) {
        toast(`已导出到：${savedFiles[0]}（已生成重做单，做完后可按题号登记掌握度）`, 'success', 5200)
      } else {
        toast(`已导出「${savedFiles[0]}」（已生成重做单，做完后可按题号登记掌握度）`, 'success', 4600)
      }
    }
    if (warnings.length) {
      const detail = warnings.slice(0, 2).join('；')
      toast(warnings.length > 2 ? `${detail} 等 ${warnings.length} 条提示` : detail, 'warning', 6200)
    }
  } catch (error) {
    toast('导出失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    exporting.value = false
    exportingLabel.value = ''
  }
}

async function generateContent(question: Question): Promise<void> {
  if (!state.settings.ai.baseUrl.trim()) {
    toast('请先在「设置」中填写 AI 接口地址', 'warning')
    return
  }
  contentBusyId.value = question.id
  delete contentErrors[question.id]
  try {
    const image = await buildLayoutImage(question)
    const result = await recognizeQuestionLayout(state.settings.ai, image)
    await updateQuestion(question.id, { content: result.content, text: result.text })
    toast(`题目文档已生成：${result.mathCount} 个公式、${result.figureCount} 个图形`, 'success', 3800)
  } catch (error) {
    contentErrors[question.id] = (error as Error).message || '生成失败'
    toast('题目文档生成失败：' + contentErrors[question.id], 'error', 6200)
  } finally {
    contentBusyId.value = null
  }
}

async function generateAllContent() {
  if (!state.settings.ai.baseUrl.trim()) {
    toast('请先在「设置」中填写 AI 接口地址', 'warning')
    return
  }
  contentGeneratingAll.value = true
  try {
    for (const question of [...missingContentQuestions.value]) {
      await generateContent(question)
    }
    if (!missingContentQuestions.value.length) toast('全部题目文档已生成', 'success', 3000)
  } finally {
    contentGeneratingAll.value = false
  }
}

async function exportAsImage() {
  contentMissingOpen.value = false
  // 弹窗里的「按原图导出全部」= 切到原图模式再导，已识别的题同样按原图，语义与按钮一致
  options.contentMode = 'image'
  await runExport(selectedQuestions.value)
}

/** 切换题目内容来源：「原图导出」任何时候都可选，不受是否已识别影响 */
function setContentMode(mode: 'auto' | 'image') {
  if (options.contentMode === mode) return
  options.contentMode = mode
  if (mode === 'image') {
    // 已全部识别时仍允许导原图，这里只提示一句，不做任何禁用
    const recognized = selectedQuestions.value.length - missingContentQuestions.value.length
    if (recognized > 0) {
      toast(`${recognized} 道已识别的题也将按原图导出`, 'info', 3000)
    }
  }
}

</script>

<template>
  <div class="view export-page">
    <div class="export-subnav">
      <button
        class="subnav-tab"
        :class="{ active: ui.exportTab === 'export' }"
        @click="ui.exportTab = 'export'"
      >
        <FileDown :size="14" />
        <span>导出错题卷</span>
        <span v-if="selectedQuestions.length" class="subnav-badge">{{ selectedQuestions.length }}</span>
      </button>
      <button
        class="subnav-tab"
        :class="{ active: ui.exportTab === 'checkin' }"
        @click="ui.exportTab = 'checkin'"
      >
        <ClipboardCheck :size="14" />
        <span>重做单登记</span>
        <span v-if="pendingCheckinCount" class="subnav-badge is-warn">{{ pendingCheckinCount }} 待登记</span>
        <span v-else-if="exportRecordCount" class="subnav-badge">{{ exportRecordCount }}</span>
      </button>
      <div class="toolbar-spacer" />
      <span class="hint">导出后自动留存重做单，学生做完即可按纸质卷题号逐题登记掌握度</span>
    </div>

    <ExportCheckinPanel v-if="ui.exportTab === 'checkin'" />

    <div v-else class="export-body">
    <div class="export-main">
      <div class="export-toolbar">
        <span class="hint">已选 <strong style="color: var(--text)">{{ selectedQuestions.length }}</strong> 道题</span>
        <button class="btn btn-sm btn-primary" :disabled="!pendingStudentQuestions.length" @click="selectPending">
          <FileDown :size="13" /> 一键选未掌握/半懂 ({{ pendingStudentQuestions.length }})
        </button>
        <button class="btn btn-ghost btn-sm" @click="ui.view = 'bank'"><ArrowLeft :size="13" /> 返回题库挑选</button>
        <button class="btn btn-ghost btn-sm" :disabled="!totalQuestions || ui.exportIds.length === totalQuestions" @click="addAll">全选题库</button>
        <button v-if="ui.exportIds.length" class="btn btn-ghost btn-sm" @click="clearAll">清空</button>
        <div class="toolbar-spacer" />
        <button class="btn btn-sm" :class="{ 'btn-primary': showLibrary }" @click="showLibrary = !showLibrary">
          <Plus :size="13" /> 从题库添加
          <ChevronUp v-if="showLibrary" :size="13" />
          <ChevronDown v-else :size="13" />
        </button>
      </div>

      <div v-if="showLibrary" class="library-panel">
        <div class="search-box" style="width: 100%; max-width: 420px">
          <Search :size="14" style="position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--text-3)" />
          <input v-model="libraryKeyword" class="input" style="padding-left: 30px" placeholder="搜索题干或知识点，快速添加题目…" />
        </div>
        <div v-if="!libraryQuestions.length" class="hint" style="padding: 10px 0">没有可添加的题目，或题库已全部选中。</div>
        <div v-else class="library-grid">
          <div v-for="q in libraryQuestions" :key="q.id" class="library-item">
            <img v-if="q.image" :src="q.image" loading="lazy" />
            <div style="flex: 1; min-width: 0">
              <div class="library-text">{{ q.text || '（暂无题干文字）' }}</div>
              <div class="hint" style="font-size: 11px">{{ q.question_type }} · 难度 {{ q.difficulty }}</div>
            </div>
            <button class="btn btn-sm btn-primary" @click="addQuestion(q.id)"><Plus :size="12" /> 添加</button>
          </div>
        </div>
      </div>

      <div class="selected-area">
        <div v-if="!selectedQuestions.length" class="empty">
          <div class="empty-icon"><Package :size="24" /></div>
          <div class="empty-title">还没有选择题目</div>
          <div class="empty-desc">可以一键带入当前学员所有未掌握与半懂的错题，或到错题本里手动勾选。</div>
          <div style="display: flex; gap: 8px; margin-top: 6px; flex-wrap: wrap; justify-content: center">
            <button v-if="pendingStudentQuestions.length" class="btn btn-primary" @click="selectPending">
              <FileDown :size="14" /> 一键选未掌握/半懂 ({{ pendingStudentQuestions.length }})
            </button>
            <button class="btn" :class="{ 'btn-primary': !pendingStudentQuestions.length }" @click="ui.view = 'bank'">去错题本挑选</button>
            <button class="btn" @click="showLibrary = true"><Plus :size="14" /> 从题库添加</button>
          </div>
        </div>

        <template v-else>
          <div class="selected-head">
            <div class="hint">
              拖动左侧手柄或点右侧上下移调整顺序（会切到「自定义」）；图片题可拖「宽」滑块拉大拉小（100% 即铺满）。
            </div>
            <div class="head-actions">
              <span class="badge badge-indigo">{{ ORDER_MODES.find((item) => item.key === orderMode)?.label }}</span>
              <template v-if="imageQuestions.length">
                <button class="btn btn-ghost btn-sm" title="把所有图片题设为铺满内容宽度" @click="applyScaleToImageQuestions(1)">
                  图片统一铺满
                </button>
                <button class="btn btn-ghost btn-sm" title="恢复按原图尺寸显示" @click="applyScaleToImageQuestions(null)">恢复自动</button>
              </template>
              <span class="hint">共 {{ selectedQuestions.length }} 题</span>
            </div>
          </div>
          <div class="selected-list">
            <div
              v-for="(q, index) in selectedQuestions"
              :key="q.id"
              class="selected-row"
              :class="{ dragging: dragIndex === index }"
              draggable="true"
              @dragstart="onDragStart(index)"
              @dragover.prevent
              @drop.prevent="onDrop(index)"
              @dragend="dragIndex = null"
            >
              <div class="drag-handle"><GripVertical :size="15" /></div>
              <div class="order-badge">{{ index + 1 }}</div>
              <div class="thumb"><img v-if="q.image" :src="q.image" loading="lazy" /></div>
              <div style="flex: 1; min-width: 0">
                <div class="row-text">{{ q.text || '（图片题 · 导出按原图排版）' }}</div>
                <div class="row-meta">
                  <span class="badge badge-gray">{{ q.question_type }}</span>
                  <span class="hint" style="font-size: 11px">ID {{ q.id }}</span>
                  <span class="hint" style="font-size: 11px">难度 {{ q.difficulty }}</span>
                  <span v-if="q.knowledge.length" class="hint" style="font-size: 11px">· {{ q.knowledge.slice(0, 2).join(' / ') }}</span>
                  <span class="hint" style="font-size: 11px">· {{ paperOf(q)?.title }}</span>
                </div>
              </div>
              <div v-if="forceImageMode ? !!q.image : !hasContentDoc(q.content)" class="row-size" @dragstart.stop.prevent>
                <span class="size-cap">宽</span>
                <ImageSizeControl :model-value="q.image_scale" @update:model-value="setScale(q, $event)" />
              </div>
              <div v-else class="row-size is-skipped" title="该题已生成题目文档，导出时按排版内容显示，图片宽度不影响结果">
                按文档排版
              </div>
              <div class="row-actions">
                <button class="btn btn-ghost btn-icon" title="上移" :disabled="index === 0" @click="move(index, -1)"><ChevronUp :size="14" /></button>
                <button class="btn btn-ghost btn-icon" title="下移" :disabled="index === selectedQuestions.length - 1" @click="move(index, 1)"><ChevronDown :size="14" /></button>
                <button class="btn btn-ghost btn-icon" title="移出" @click="removeQuestion(q.id)"><X :size="14" /></button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <aside class="inspector">
      <div class="section-title" style="margin-bottom: 10px">导出格式</div>
      <div class="format-list">
        <button
          v-for="item in formats"
          :key="item.key"
          class="format-card"
          :class="{ active: format === item.key }"
          @click="format = item.key"
        >
          <div class="format-icon"><component :is="item.icon" :size="17" /></div>
          <div style="flex: 1; min-width: 0">
            <div class="format-title">{{ item.label }}</div>
            <div class="format-desc">{{ item.desc }}</div>
          </div>
          <span v-if="format === item.key" class="format-check"><Check :size="13" /></span>
        </button>
      </div>

      <div class="divider" />

      <div class="section-title" style="margin-bottom: 8px">题目内容</div>
      <div class="mode-list">
        <button class="mode-card" :class="{ active: !forceImageMode }" @click="setContentMode('auto')">
          <div class="mode-icon"><FileText :size="15" /></div>
          <div style="flex: 1; min-width: 0">
            <div class="mode-title">按题目文档排版</div>
            <div class="mode-desc">已识别的题重排版，未识别的题自动用原图</div>
          </div>
          <span v-if="!forceImageMode" class="format-check"><Check :size="12" /></span>
        </button>
        <button class="mode-card" :class="{ active: forceImageMode }" @click="setContentMode('image')">
          <div class="mode-icon"><ScanLine :size="15" /></div>
          <div style="flex: 1; min-width: 0">
            <div class="mode-title">原图导出</div>
            <div class="mode-desc">全部题目按截图原样导出，不论是否已识别</div>
          </div>
          <span v-if="forceImageMode" class="format-check"><Check :size="12" /></span>
        </button>
      </div>
      <div class="hint" style="margin-top: 6px; line-height: 1.6">
        原图导出始终可用：即使题目已识别，选它也只输出原图。
      </div>

      <div class="divider" />

      <div class="section-title" style="margin-bottom: 8px">题目顺序</div>
      <div class="order-row">
        <select class="select" :value="orderMode" @change="onOrderModeChange">
          <option v-for="item in ORDER_MODES" :key="item.key" :value="item.key">{{ item.label }}</option>
        </select>
        <button v-if="orderMode === 'random'" class="btn btn-sm" @click="refreshRandomOrder">重新随机</button>
      </div>
      <div class="hint" style="margin-top: 6px; line-height: 1.6">{{ orderHint }}</div>
      <div v-if="selectedQuestions.length" class="order-preview" :title="orderPreview">{{ orderPreview }}</div>

      <div class="divider" />

      <div class="section-title" style="margin-bottom: 10px">排版设置</div>
      <div class="field">
        <label class="label">试卷标题</label>
        <input v-model="options.title" class="input" placeholder="导出文件中的标题" @input="titleEdited = true" />
      </div>
      <div class="field">
        <label class="label">副标题 / 说明</label>
        <input v-model="options.subtitle" class="input" placeholder="例如：初三物理 · 第一轮复习" @input="subtitleEdited = true" />
      </div>

      <div class="switch-row">
        <div>
          同时导出两份
          <div class="hint" style="margin-top: 2px">
            {{ format === 'zip' ? 'ZIP 为原图素材包，不适用双份导出' : '自动生成「试题版（无答案）」与「答案版」各一份' }}
          </div>
        </div>
        <button
          class="switch"
          :class="{ on: twoCopiesActive }"
          :disabled="format === 'zip'"
          @click="exportTwoCopies = !exportTwoCopies"
        />
      </div>
      <div class="switch-row">
        <div>
          包含参考答案
          <div class="hint" style="margin-top: 2px">
            {{ format === 'zip' ? '答案写入题目清单' : twoCopiesActive ? '两份模式自动生成答案版' : '答案显示在每题下方' }}
          </div>
        </div>
        <button class="switch" :class="{ on: options.showAnswer }" :disabled="twoCopiesActive" @click="toggleAnswers()" />
      </div>
      <div class="switch-row">
        <div>每题独立一页</div>
        <button class="switch" :class="{ on: options.onePerPage }" @click="options.onePerPage = !options.onePerPage" />
      </div>
      <div class="switch-row">
        <div>
          显示题号
          <div class="hint" style="margin-top: 2px">默认开启，每题前标注题号（1. 2. 3. …）</div>
        </div>
        <button class="switch" :class="{ on: options.showNumber }" @click="options.showNumber = !options.showNumber" />
      </div>

      <div class="row-2" style="margin-top: 12px">
        <div class="field">
          <label class="label">纸张</label>
          <select v-model="options.pageSize" class="select">
            <option value="a4">A4</option>
            <option value="letter">Letter</option>
          </select>
        </div>
        <div class="field">
          <label class="label">页边距 · {{ options.margin }} mm</label>
          <input v-model.number="options.margin" type="range" min="8" max="30" step="2" style="width: 100%; accent-color: var(--accent)" />
        </div>
      </div>

      <div class="field">
        <label class="label">{{ format === 'zip' ? '题目图片宽度' : '题目内容宽度' }} · {{ Math.round(options.scale * 100) }}%</label>
        <input v-model.number="options.scale" type="range" min="0.6" max="1" step="0.05" style="width: 100%; accent-color: var(--accent)" />
      </div>

      <div class="field">
        <label class="label">文件名</label>
        <input v-model="options.fileName" class="input" placeholder="默认与标题一致" />
      </div>

      <button class="btn btn-primary btn-lg" style="width: 100%; margin-top: 4px" :disabled="!selectedQuestions.length || exporting" @click="doExport">
        <Loader2 v-if="exporting" :size="16" class="spin" />
        <Download v-else :size="16" />
        {{ exporting ? '正在导出…' : twoCopiesActive ? `导出两份（试题+答案）· ${selectedQuestions.length} 道题` : `导出 ${selectedQuestions.length} 道题` }}
      </button>
      <div v-if="exporting" class="hint" style="text-align: center; margin-top: 8px">{{ exportingLabel }}</div>

      <div v-if="format !== 'zip' && !forceImageMode && missingContentQuestions.length" class="export-warning">
        <AlertTriangle :size="13" /> {{ missingContentQuestions.length }} 道题为图片题，将按原图排版导出。
      </div>

      <div v-if="format !== 'zip' && forceImageMode" class="export-warning is-info">
        <ScanLine :size="13" /> 已选原图导出：{{ selectedQuestions.length }} 道题全部按原图输出{{ allRecognized ? '（含已识别的题）' : '' }}。
      </div>

      <div v-if="forceImageMode && noImageQuestions.length" class="export-warning">
        <AlertTriangle :size="13" /> {{ noImageQuestions.length }} 道题没有原图，将退回按题目文档排版。
      </div>

      <div v-if="selectedQuestions.length > 100" class="export-warning">
        <AlertTriangle :size="13" /> 题目超过 100 道，导出与排版可能需要较长时间。
      </div>

      <div class="hint" style="margin-top: 12px; line-height: 1.7">
        <template v-if="forceImageMode">
          导出说明：当前为「原图导出」，所有题目按截图原样输出，不使用已识别的排版内容；图片宽度按右侧「宽」比例控制（100% 即铺满内容宽度）。若想用识别后的清晰排版，把上面切回「按题目文档排版」即可。
        </template>
        <template v-else>
          导出说明：PDF / Word / PPT 按「题目文档」的结构化内容重新排版，ZIP 始终导出题目原图。未识别的图片题按原图尺寸或右侧「宽」比例导出；想全部出原图可直接选「原图导出」。
        </template>
        <template v-if="twoCopiesActive">
          默认同时导出两份文件：<strong>试题版</strong>不含答案，<strong>答案版</strong>在每题下方附参考答案，文件名自动加「-试题版」「-答案版」后缀。
        </template>
        点击导出会弹出保存位置选择窗口；导出完成后将自动生成一份重做单，方便后续按题号登记掌握情况。
      </div>
    </aside>
    </div>
  </div>

  <AppModal v-if="missingOpen" title="有题目还没有填写参考答案" :width="640" @close="missingOpen = false">
    <template #description>
      已勾选「包含参考答案」，以下 {{ missingQuestions.length }} 道题没有答案，导出时会跳过它们的答案。请前往题目文档补充并保存，返回后列表会自动刷新。
    </template>

    <div class="missing-list">
      <div v-for="q in missingQuestions" :key="q.id" class="missing-row">
        <div class="missing-head">
          <button
            class="missing-thumb"
            title="查看题目图片"
            @click="missingPreviewId = missingPreviewId === q.id ? null : q.id"
          >
            <img v-if="q.image" :src="q.image" loading="lazy" />
          </button>
          <div style="flex: 1; min-width: 0">
            <div class="missing-text">{{ q.text || '（暂无题干文字）' }}</div>
            <div class="hint" style="font-size: 11px">{{ q.question_type }} · {{ paperOf(q)?.title || '截图速存' }}</div>
          </div>
          <button class="btn btn-sm" @click="goToQuestion(q)">
            <ArrowRight :size="12" /> 去查看
          </button>
        </div>
        <img v-if="missingPreviewId === q.id && q.image" class="missing-preview" :src="q.image" />
      </div>
    </div>

    <template #actions>
      <button class="btn" @click="missingOpen = false">关闭</button>
    </template>
  </AppModal>

  <AppModal v-if="contentMissingOpen" title="有题目还没有生成题目文档" :width="720" @close="contentMissingOpen = false">
    <template #description>
      已勾选 {{ selectedQuestions.length }} 道题，其中 {{ missingContentQuestions.length }} 道是图片题或还没有 AI 识别的题目文档。
      可以点「按原图导出全部」直接把全部题目按原图导出（已识别的题也出原图），或先在下方生成题目文档再回来按排版导出。
    </template>

    <div v-if="missingContentQuestions.length" class="content-missing-toolbar">
      <span class="hint">共 {{ missingContentQuestions.length }} 道待生成</span>
      <button class="btn btn-sm" :disabled="contentBusy" @click="generateAllContent">
        <Loader2 v-if="contentGeneratingAll" :size="12" class="spin" />
        <Sparkles v-else :size="12" /> 全部生成
      </button>
    </div>

    <div v-if="!missingContentQuestions.length" class="content-missing-empty">
      <Check :size="18" /> 所有题目文档已生成，可以继续导出。
    </div>

    <div v-else class="missing-list">
      <div v-for="q in missingContentQuestions" :key="q.id" class="missing-row">
        <div class="missing-head">
          <button
            class="missing-thumb"
            title="查看题目图片"
            @click="missingPreviewId = missingPreviewId === q.id ? null : q.id"
          >
            <img v-if="q.image" :src="q.image" loading="lazy" />
          </button>
          <div style="flex: 1; min-width: 0">
            <div class="missing-text">{{ q.text || '（图片题，导出时按原图排版）' }}</div>
            <div class="hint" style="font-size: 11px">{{ q.question_type }} · {{ paperOf(q)?.title || '截图速存' }}</div>
            <div v-if="contentErrors[q.id]" class="content-missing-error">{{ contentErrors[q.id] }}</div>
          </div>
          <button class="btn btn-sm" :disabled="contentBusy || !q.image" @click="generateContent(q)">
            <Loader2 v-if="contentBusyId === q.id" :size="12" class="spin" />
            <Sparkles v-else :size="12" /> {{ contentErrors[q.id] ? '重试' : 'AI 生成' }}
          </button>
        </div>
        <img v-if="missingPreviewId === q.id && q.image" class="missing-preview" :src="q.image" />
      </div>
    </div>

    <template #actions>
      <button class="btn" @click="contentMissingOpen = false">取消</button>
      <button class="btn btn-primary" :disabled="contentBusy" @click="exportAsImage">
        按原图导出全部
      </button>
    </template>
  </AppModal>
</template>

<style scoped src="./ExportView.css"></style>