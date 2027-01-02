<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import {
  ArrowRight,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  FileDown,
  Filter,
  GraduationCap,
  Loader2,
  Maximize2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Tag,
  Trash2,
  UserPlus,
  X
} from 'lucide-vue-next'
import AppModal from '../components/AppModal.vue'
import ContentEditor from '../components/ContentEditor.vue'
import GradeSelect from '../components/GradeSelect.vue'
import LayoutSwitch from '../components/LayoutSwitch.vue'
import QuestionPaperView from '../components/QuestionPaperView.vue'
import QuickShotDialog from '../components/QuickShotDialog.vue'
import SubjectInput from '../components/SubjectInput.vue'
import { useGridLayout } from '../composables/useGridLayout'
import {
  addKnowledgePoint,
  batchLayout,
  contextOfQuestion,
  deleteQuestion,
  paperOf,
  quickIndexOf,
  questionOriginOf,
  removePendingAnswer,
  setLayoutCols,
  shareQuestionToStudents,
  studentOwnsQuestion,
  setQuestionMastery,
  setQuestionsMastery,
  state,
  ui,
  updateQuestion,
  type PendingAnswer,
  type ShareQuestionResult
} from '../store'
import { toast } from '../composables/toast'
import { analyzeQuestion, recommendKnowledge } from '../utils/ai'
import {
  docToPlainText,
  hasContentDoc,
  recognizeAnswerLayout,
  recognizeQuestionLayout,
  summarizeContent
} from '../utils/layout'
import { buildLayoutImage, cropRegionsImage } from '../utils/layoutImage'
import { requestStopBatchRecognition, startBatchRecognition } from '../utils/batchRecognition'
import { normalizeRecognizedDoc } from '../utils/reflow'
import { escapeHtml, renderMathSnippet } from '../utils/mathText'
import { answerTag, questionTag, quickTag, subjectName } from '../utils/label'
import { answerSourceLabel, hasAnswerContent, isImageOnlyAnswer } from '../utils/answer'
import { compressImage } from '../utils/image'
import { ensureQuestionImages } from '../utils/questionImages'
import { invertIdSelection, selectAllIds, toggleIdSelection } from '../utils/selection'
import { useBankFilters } from '../composables/useBankFilters'
import { useBankBulk } from '../composables/useBankBulk'
import { COMMON_SUBJECTS, DIFFICULTY_LABELS, MASTERY_META, QUESTION_TYPES, TYPE_BADGE_CLASS, DEFAULT_ERROR_TAGS, gradeRank, type AnswerBlock, type ContentDoc, type LayoutCols, type Mastery, type Question } from '../types'

const {
  keyword,
  filterSubject,
  filterGrade,
  filterYear,
  filterType,
  filterDifficulty,
  filterKnowledge,
  filterPaper,
  filterStudent,
  filterErrorTag,
  filterMastery,
  filterDetached,
  sortBy,
  pageIndex,
  pageSize,
  years,
  subjectOptions,
  subjectCandidates,
  gradeOptions,
  knowledgeOptions,
  errorTagOptions,
  studentOptions,
  filtered,
  totalPages,
  paged,
  hasFilters,
  unrecognizedQuestions,
  highlight,
  resetFilters
} = useBankFilters()

/**
 * 版式（每行 1/2/4 列）：读到全局偏好，改了立刻回流到设置并落库。
 * 卡片最小可读宽度 232px——四列装不下时 useGridLayout 会自动降到两列。
 */
const layoutCols = computed<LayoutCols>({
  get: () => ui.layoutCols,
  set: (value) => void setLayoutCols(value)
})
const { gridEl, cols: gridCols, gridClass, gridStyle } = useGridLayout(layoutCols, { two: 232, four: 168 })
const draft = ref<Question | null>(null)
const dirty = ref(false)
const saving = ref(false)
const aiBusy = ref<'' | 'knowledge' | 'analysis'>('')
const answerRecognizing = ref(false)
const answerPickTargetId = ref<number | null>(null)
const answerPickBusy = ref(false)
const answerPickStep = ref('')
const answerPickError = ref('')
const answerOverwriteTarget = ref<Question | null>(null)
/** 覆盖确认弹窗要执行的动作：识别后覆盖 / 只存图覆盖 */
const answerOverwriteMode = ref<'recognize' | 'image'>('recognize')
const pendingDelete = ref<Question | null>(null)
/** 「设置到其他学员」弹窗：勾选目标学员 → 批量复制题目 → 展示成功 / 跳过 / 失败结果 */
const shareOpen = ref(false)
const shareStudentIds = ref<number[]>([])
const shareBusy = ref(false)
const shareResults = ref<ShareQuestionResult[] | null>(null)
const imagePreview = ref('')
const layoutBusy = ref(false)
const layoutStatus = ref('')
const pendingLayout = ref(false)
const pendingBatch = ref(false)
const batchKnowledge = ref(false)
const batchAnalysis = ref(false)
const paperOpen = ref(false)
const quickOpen = ref(false)
let suppressDirty = false

const {
  lessonJudgeOpen,
  judging,
  subjectModal,
  bulkSubject,
  gradeModal,
  bulkGrade,
  subjectDraft,
  pendingExportQuestions,
  markMastered,
  applyBulkMastery,
  cycleMastery,
  tagSelected,
  setMastery,
  toggleErrorTag,
  onBulkTag,
  openSubjectModal,
  openGradeModal,
  applyGradeToSelected,
  onGradeChange,
  applySubjectToSelected,
  onSubjectCommit,
  goExportPending
} = useBankBulk(draft, filterStudent)

/** 可设置的目标学员：除原题所属学员以外的全部学员 */
const shareCandidates = computed(() => state.students.filter((student) => student.id !== draft.value?.student_id))
const shareOrigin = computed(() => (draft.value ? questionOriginOf(draft.value) : ''))
const shareSummary = computed(() => {
  const results = shareResults.value ?? []
  return {
    success: results.filter((item) => item.status === 'success').length,
    skipped: results.filter((item) => item.status === 'skipped').length,
    failed: results.filter((item) => item.status === 'failed').length
  }
})

/** 该学员的错题本里是否已有这道题（原题或同源副本）——列表里提前标出，提交后会跳过 */
function shareOwnedBy(studentId: number): boolean {
  return studentOwnsQuestion(studentId, shareOrigin.value)
}

function toggleShareStudent(studentId: number): void {
  shareStudentIds.value = shareStudentIds.value.includes(studentId)
    ? shareStudentIds.value.filter((id) => id !== studentId)
    : [...shareStudentIds.value, studentId]
}

function toggleShareAll(): void {
  const all = shareCandidates.value.map((student) => student.id)
  shareStudentIds.value = all.length && shareStudentIds.value.length === all.length ? [] : all
}

async function openShareDialog(): Promise<void> {
  if (!draft.value) return
  // 先保存当前编辑：批量设置以已保存的题目内容为准，避免把未保存的改动漏掉
  if (dirty.value) await flushDraft(true)
  shareResults.value = null
  shareStudentIds.value = []
  shareOpen.value = true
}

function closeShareDialog(): void {
  if (shareBusy.value) return
  shareOpen.value = false
  shareResults.value = null
}

function shareStatusLabel(status: ShareQuestionResult['status']): string {
  return status === 'success' ? '成功' : status === 'skipped' ? '跳过' : '失败'
}

async function applyShare(): Promise<void> {
  const source = draft.value
  if (!source || shareBusy.value) return
  const ids = [...shareStudentIds.value]
  if (!ids.length) {
    toast('请先勾选要设置的学员', 'warning')
    return
  }
  shareBusy.value = true
  try {
    const results = await shareQuestionToStudents(source.id, ids)
    shareResults.value = results
    // 原题可能刚补了 uid（副本据此判重）：同步回草稿，便于再次打开时标出「已拥有」
    const fresh = state.questions.find((q) => q.id === source.id)
    if (fresh && draft.value?.id === fresh.id) {
      draft.value.uid = fresh.uid
      draft.value.origin_uid = fresh.origin_uid
    }
    const ok = results.filter((item) => item.status === 'success').length
    const skipped = results.filter((item) => item.status === 'skipped').length
    const failed = results.filter((item) => item.status === 'failed').length
    const parts = [`成功 ${ok}`]
    if (skipped) parts.push(`跳过 ${skipped}`)
    if (failed) parts.push(`失败 ${failed}`)
    toast(`设置到其他学员：${parts.join('，')}`, failed ? 'warning' : 'success', 3600)
  } catch (error) {
    toast('批量设置失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    shareBusy.value = false
  }
}

/** 只重试失败项：回到勾选态并预选之前失败的学员 */
function retryShareFailed(): void {
  const failed = (shareResults.value ?? []).filter((item) => item.status === 'failed').map((item) => item.studentId)
  if (!failed.length) return
  shareStudentIds.value = failed
  shareResults.value = null
}

const activePaper = computed(() => (draft.value ? paperOf(draft.value) : undefined))
const contentStats = computed(() => (draft.value?.content ? summarizeContent(draft.value.content) : null))
const hasDraftContent = computed(() => hasContentDoc(draft.value?.content))
const editorContent = computed<ContentDoc>(() => draft.value?.content ?? { type: 'doc', content: [] })
const paperImage = computed(() => draft.value?.image ?? '')
const paperTitle = computed(() => {
  if (!draft.value) return '题目文档'
  return `${questionLabelOf(draft.value)} · 题目文档`
})
const draftStoreQuestion = computed(() =>
  draft.value ? state.questions.find((q) => q.id === draft.value!.id) : undefined
)
/** 后台批量识别更新题目后，同步当前打开的文档；有未保存编辑时以用户内容为准 */
watch(
  () => draftStoreQuestion.value?.content,
  (content) => {
    if (!draft.value || dirty.value || !content) return
    const latest = draftStoreQuestion.value
    draft.value.content = JSON.parse(JSON.stringify(content)) as ContentDoc
    draft.value.text = latest?.text ?? draft.value.text
    draft.value.knowledge = [...(latest?.knowledge ?? [])]
    draft.value.analysis = latest?.analysis ?? ''
  }
)
const activePending = computed(() => ui.pendingAnswers.find((item) => item.id === ui.activePendingAnswerId) ?? null)
/** 当前答案框在其来源试卷内的序号（从 1 开始） */
const activePendingIndex = computed(() => {
  const pending = activePending.value
  if (!pending) return 0
  return ui.pendingAnswers.filter((item) => item.paperId === pending.paperId).findIndex((item) => item.id === pending.id) + 1
})
const answerPickPaper = computed(() => {
  const pending = activePending.value
  return pending ? state.papers.find((p) => p.id === pending.paperId) ?? null : null
})
const activePendingLabel = computed(() => answerTag(answerPickPaper.value?.subject, activePendingIndex.value))
const answerPickTarget = computed(() => state.questions.find((q) => q.id === answerPickTargetId.value) ?? null)
const answerPickSummaryHtml = computed(() => {
  const question = answerPickTarget.value
  if (!question) return ''
  const line = (question.text || '').split('\n').map((item) => item.trim()).find(Boolean) || '（无题干文字）'
  const prefix = `${questionLabelOf(question)} · ${paperOf(question)?.title || '未关联试卷'} · `
  return `${escapeHtml(prefix)}${renderMathSnippet(line, { maxLength: 110 })}`
})
const answerOverwriteLabel = computed(() =>
  answerOverwriteTarget.value ? questionLabelOf(answerOverwriteTarget.value) : ''
)

watch(draft, () => {
  if (!suppressDirty) dirty.value = true
}, { deep: true })

watch(
  () => [ui.pendingAnswers.length, ui.activePendingAnswerId] as const,
  () => {
    answerPickTargetId.value = null
    validatePendingAnswer()
    // 进入选择态时收起题目文档，避免遮住底部操作栏
    if (ui.activePendingAnswerId != null) paperOpen.value = false
  }
)

/** 弹窗摘要：截断但不切断公式，$...$ 渲染成可视化公式（异常时降级原文） */
function snippetHtml(text: string, maxLength = 110): string {
  return renderMathSnippet(text, { maxLength })
}

/** 卡片题干：公式渲染 + 关键词高亮；无文字时保留原占位提示 */
function cardTextHtml(text: string): string {
  if (!text) return '<span style="color:#a2a9b8">（图片题 · 导出按原图排版）</span>'
  return renderMathSnippet(text, { maxLength: 110, highlight })
}

/** 题目在其所属试卷内的序号（从 1 开始） */
function questionIndexInPaper(question: Question): number {
  return state.questions.filter((q) => q.paper_id === question.paper_id).findIndex((q) => q.id === question.id) + 1
}

/** 题目编号：有试卷时用「学科 + 卷内序号」，独立错题用「学科·独N」，截图速存用「学科·速N」（无学科时退回「速存N」） */
function questionLabelOf(question: Question): string {
  const ctx = contextOfQuestion(question)
  const paper = paperOf(question)
  if (paper) return questionTag(ctx.subject, questionIndexInPaper(question))
  const index = Math.max(1, quickIndexOf(question))
  if (ctx.paper_title) return `${subjectName(ctx.subject)}·独${index}`
  if (ctx.subject.trim()) return `${subjectName(ctx.subject)}·速${index}`
  return quickTag(index)
}

/** 卡片底部来源行：学员 · 试卷 · 独立错题 */
function sourceLine(question: Question): string {
  const ctx = contextOfQuestion(question)
  const parts = [ctx.student_name, ctx.paper_title || (question.paper_id == null ? '独立错题' : '')]
  return parts.filter(Boolean).join(' · ') || '未指定来源'
}

function toggleSelect(id: number) {
  ui.exportIds = toggleIdSelection(ui.exportIds, id)
}

function selectAllVisible() {
  ui.exportIds = selectAllIds(ui.exportIds, filtered.value.map((q) => q.id))
  toast(`已选中 ${ui.exportIds.length} 道题`, 'success', 1800)
}

/** 反选整个筛选结果（不只当前页）；筛选外的勾选保持不变 */
function invertVisibleSelection() {
  ui.exportIds = invertIdSelection(ui.exportIds, filtered.value.map((q) => q.id))
  toast(`当前已选 ${ui.exportIds.length} 道题`, 'info', 1800)
}

function clearSelection() {
  ui.exportIds = []
}

function goExport() {
  if (!ui.exportIds.length) {
    toast('请先勾选需要导出的题目', 'warning')
    return
  }
  ui.exportTab = 'export'
  ui.view = 'export'
}

async function flushDraft(silent = true): Promise<void> {
  if (!draft.value || !dirty.value) return
  await saveDraft(silent)
}

async function openQuestion(question: Question) {
  if (draft.value && dirty.value) await flushDraft(true)
  ui.activeQuestionId = question.id
  suppressDirty = true
  // 草稿是普通对象副本，先确保原图与答案图已从 assets 读入内存
  await ensureQuestionImages([question])
  draft.value = {
    ...question,
    // image / answerImage 在题库对象上是不可枚举的惰性 getter（按需从 assets 取图），
    // 对象展开不会带过来；草稿是普通副本，必须显式拷贝已加载的 dataURL，
    // 否则编辑面板看不到原图，保存时还会把答案图当成「被清空」
    image: question.image || '',
    answerImage: question.answerImage || undefined,
    knowledge: [...question.knowledge],
    regions: [...question.regions],
    content: question.content ? (JSON.parse(JSON.stringify(question.content)) as ContentDoc) : undefined,
    answerBlocks: question.answerBlocks ? (JSON.parse(JSON.stringify(question.answerBlocks)) as AnswerBlock[]) : undefined
  }
  subjectDraft.value = contextOfQuestion(question).subject
  paperOpen.value = false
  await nextTick()
  suppressDirty = false
  dirty.value = false
}

async function saveDraft(silent = false) {
  if (!draft.value) return
  saving.value = true
  try {
    const current = draft.value
    await updateQuestion(current.id, {
      text: current.content ? docToPlainText(current.content) : current.text,
      content: current.content,
      answer: current.answer,
      answerImage: current.answerImage,
      answerBlocks: current.answerBlocks,
      difficulty: current.difficulty,
      question_type: current.question_type,
      knowledge: [...current.knowledge],
      analysis: current.analysis
    })
    for (const name of current.knowledge) {
      await addKnowledgePoint(name, paperOf(current)?.subject ?? '')
    }
    dirty.value = false
    if (!silent) toast('已保存题目修改', 'success')
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    saving.value = false
  }
}

async function runAi(kind: 'knowledge' | 'analysis') {
  if (!draft.value) return
  const text = (draft.value.content ? docToPlainText(draft.value.content) : draft.value.text).trim()
  if (!text) {
    toast('题目还没有文字内容，请先生成题目文档或手动补充题干', 'warning')
    return
  }
  aiBusy.value = kind
  try {
    const config = state.settings.ai
    if (kind === 'knowledge') {
      const result = await recommendKnowledge(
        config,
        { text, subject: activePaper.value?.subject ?? '', grade: activePaper.value?.grade ?? '' },
        state.knowledge.map((k) => k.name)
      )
      const subject = activePaper.value?.subject ?? ''
      for (const name of result) {
        await addKnowledgePoint(name, subject)
      }
      for (const name of result) {
        if (!draft.value.knowledge.includes(name)) draft.value.knowledge.push(name)
      }
      dirty.value = true
      toast(`AI 推荐了 ${result.length} 个知识点：${result.join('、')}`, 'success', 4200)
    } else {
      const result = await analyzeQuestion(config, {
        text,
        subject: activePaper.value?.subject ?? '',
        grade: activePaper.value?.grade ?? '',
        answer: draft.value.answer
      })
      draft.value.analysis = result
      dirty.value = true
      toast('AI 已生成题目理解，请核对后保存', 'success')
    }
  } catch (error) {
    toast((error as Error).message || 'AI 调用失败', 'error', 5200)
  } finally {
    aiBusy.value = ''
  }
}

/** 题目文档「AI 识别答案」与切割页「添加答案」共用的识别流程，保证两条入口结果一致 */
async function recognizeAnswer(imageDataUrl: string) {
  return await recognizeAnswerLayout(state.settings.ai, imageDataUrl)
}

async function recognizeAnswerFromImage(imageDataUrl: string) {
  if (!draft.value) return
  answerRecognizing.value = true
  try {
    const result = await recognizeAnswer(imageDataUrl)
    const replaced = !!draft.value.answer.trim() || !!draft.value.answerBlocks?.length
    draft.value.answer = result.text
    draft.value.answerBlocks = result.blocks
    dirty.value = true
    const figures = result.figureCount ? `，含 ${result.figureCount} 张插图` : ''
    const head = replaced ? '已用识别结果替换原答案' : '已识别并填入参考答案'
    if (result.warnings.length) {
      toast(`${head}${figures}。需人工确认：${result.warnings.slice(0, 2).join('；')}`, 'warning', 6200)
    } else {
      toast(`${head}${figures}，请核对后保存`, 'success', 4200)
    }
  } catch (error) {
    toast('答案识别失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    answerRecognizing.value = false
  }
}

function exitAnswerPick() {
  answerPickTargetId.value = null
  answerPickStep.value = ''
  answerPickError.value = ''
  answerOverwriteTarget.value = null
  answerOverwriteMode.value = 'recognize'
}

/** 待处理答案区域失效时移除该框并给出提示 */
function validatePendingAnswer() {
  const pending = activePending.value
  if (!pending) {
    answerPickTargetId.value = null
    return
  }
  if (!state.papers.some((paper) => paper.id === pending.paperId)) {
    removePendingAnswer(pending.id)
    exitAnswerPick()
    toast('答案区域信息已失效（原试卷可能已被删除），请回到「题目切割」重新框选', 'warning', 5600)
    return
  }
  const region = pending.region
  if (!region || !(region.w > 0) || !(region.h > 0)) {
    removePendingAnswer(pending.id)
    exitAnswerPick()
    toast('答案区域信息不完整，请回到「题目切割」重新框选', 'warning', 5600)
  }
}

function onQuestionCardClick(question: Question) {
  if (!activePending.value) {
    void openQuestion(question)
    return
  }
  answerPickTargetId.value = question.id
  answerPickError.value = ''
}

/** 答案框在来源试卷内的编号，如「物理1答案」 */
function pendingAnswerLabel(pending: PendingAnswer): string {
  const subject = state.papers.find((p) => p.id === pending.paperId)?.subject
  const no = ui.pendingAnswers.filter((item) => item.paperId === pending.paperId).findIndex((item) => item.id === pending.id) + 1
  return answerTag(subject, no)
}

/** 答案写入成功后统一收尾：移除答案框、退出选择态、提示剩余数量 */
function closePendingAnswer(pending: PendingAnswer, successMessage: string): void {
  const label = pendingAnswerLabel(pending)
  removePendingAnswer(pending.id)
  exitAnswerPick()
  const remains = ui.pendingAnswers.length
  toast(remains ? `${successMessage}；已移除「${label}」，还有 ${remains} 个答案框待处理` : successMessage, 'success', 4600)
}

/**
 * 取出答案框的原图。
 * 优先用框选当下就裁好的图（pending.image），这样存图不依赖原始试卷是否还能打开；
 * 缺失时才回退到按 region 重新渲染裁剪。
 */
async function resolvePendingAnswerImage(pending: PendingAnswer): Promise<string> {
  if (pending.image) return pending.image
  return await cropRegionsImage(pending.paperId, [pending.region])
}

/** 答案写入后，若题目文档正开着，把答案同步进编辑态，避免界面还显示旧答案 */
function syncDraftAnswer(questionId: number): void {
  // 有未保存的编辑时不覆盖，避免把用户正在写的内容直接冲掉
  if (draft.value?.id !== questionId || dirty.value) return
  const latest = state.questions.find((q) => q.id === questionId)
  if (!latest) return
  draft.value.answer = latest.answer
  draft.value.answerBlocks = latest.answerBlocks ? (JSON.parse(JSON.stringify(latest.answerBlocks)) as AnswerBlock[]) : undefined
  draft.value.answerImage = latest.answerImage
  dirty.value = false
}

/** 仅存答案图：不调用 AI、不做识别，直接把框选区域的原图存成答案 */
function startAnswerImageSave() {
  if (answerPickBusy.value) return
  const target = answerPickTarget.value
  const pending = activePending.value
  if (!target || !pending) {
    toast('请先在题库中点击一道题目作为目标', 'warning')
    return
  }
  answerPickError.value = ''
  if (hasAnswerContent(target)) {
    answerOverwriteMode.value = 'image'
    answerOverwriteTarget.value = target
    return
  }
  void runAnswerImageSave(target, pending)
}

function startAnswerFill() {
  if (answerPickBusy.value) return
  const target = answerPickTarget.value
  const pending = activePending.value
  if (!target || !pending) {
    toast('请先在题库中点击一道题目作为目标', 'warning')
    return
  }
  answerPickError.value = ''
  if (!state.settings.ai.baseUrl.trim()) {
    toast('「识别并填入」需要 AI 接口：请先在「设置」中填写接口地址；也可直接点「仅存答案图」跳过识别', 'warning', 5200)
    return
  }
  if (hasAnswerContent(target)) {
    answerOverwriteMode.value = 'recognize'
    answerOverwriteTarget.value = target
    return
  }
  void runAnswerFill(target, pending)
}

function confirmAnswerOverwrite() {
  const target = answerOverwriteTarget.value
  const pending = activePending.value
  const mode = answerOverwriteMode.value
  answerOverwriteTarget.value = null
  if (!target || !pending) {
    exitAnswerPick()
    return
  }
  if (mode === 'image') void runAnswerImageSave(target, pending)
  else void runAnswerFill(target, pending)
}

async function runAnswerImageSave(target: Question, pending: PendingAnswer) {
  answerPickBusy.value = true
  answerPickError.value = ''
  answerPickStep.value = '正在裁切答案区域原图…'
  let step = '答案图裁剪'
  try {
    const rawImage = await resolvePendingAnswerImage(pending)
    step = '答案图写入'
    answerPickStep.value = '正在保存答案图片…'
    const answerImage = await compressImage(rawImage).catch(() => rawImage)
    if (!answerImage || !answerImage.startsWith('data:image/')) throw new Error('答案图片为空或格式异常，请回到「题目切割」重新框选')
    // 只存图片答案：清掉原有文字与结构化块，否则导出时「有文字就盖掉图片」，用户看不到原图
    await updateQuestion(target.id, { answer: '', answerBlocks: undefined, answerImage })
    syncDraftAnswer(target.id)
    closePendingAnswer(
      pending,
      `已保存「${questionLabelOf(target)}」的答案原图（未识别）；稍后可在题目文档中点「AI 识别」转成文字`
    )
  } catch (error) {
    answerPickError.value = `${step}失败：${(error as Error).message || '未知错误'}`
    toast(answerPickError.value, 'error', 5600)
  } finally {
    answerPickBusy.value = false
    answerPickStep.value = ''
  }
}

async function runAnswerFill(target: Question, pending: PendingAnswer) {
  answerPickBusy.value = true
  answerPickError.value = ''
  answerPickStep.value = '正在读取答案区域原图…'
  let step = '答案图读取'
  try {
    const rawImage = await resolvePendingAnswerImage(pending)
    if (!rawImage) throw new Error('无法读取答案区域原图，原试卷可能已被删除，请回到「题目切割」重新框选')
    const answerImage = await compressImage(rawImage).catch(() => rawImage)
    let question = state.questions.find((q) => q.id === target.id) ?? target
    const hadContent = hasContentDoc(question.content)
    if (!hadContent) {
      step = '原图识别'
      answerPickStep.value = '步骤 1/2 · 正在识别原图生成题目文档…'
      const layoutImage = await buildLayoutImage(question)
      const layout = await recognizeQuestionLayout(state.settings.ai, layoutImage)
      await updateQuestion(question.id, { content: layout.content, text: layout.text })
      question = state.questions.find((q) => q.id === target.id) ?? question
    }
    step = '答案识别'
    answerPickStep.value = hadContent ? '步骤 1/1 · 正在识别答案…' : '步骤 2/2 · 正在识别答案…'
    const recognized = await recognizeAnswer(answerImage)
    step = '答案写入'
    answerPickStep.value = '正在写入参考答案…'
    await updateQuestion(question.id, { answer: recognized.text, answerBlocks: recognized.blocks, answerImage })
    syncDraftAnswer(question.id)
    const figures = recognized.figureCount ? `（含 ${recognized.figureCount} 张插图）` : ''
    closePendingAnswer(pending, `已写入「${questionLabelOf(question)}」的参考答案${figures}，请核对`)
  } catch (error) {
    answerPickError.value = `${step}失败：${(error as Error).message || '未知错误'}`
    toast(answerPickError.value, 'error', 5600)
  } finally {
    answerPickBusy.value = false
    answerPickStep.value = ''
  }
}

function cancelAnswerPick() {
  if (answerPickBusy.value) return
  const pending = activePending.value
  if (!pending) {
    exitAnswerPick()
    return
  }
  const label = activePendingLabel.value
  removePendingAnswer(pending.id)
  exitAnswerPick()
  const remains = ui.pendingAnswers.length
  toast(remains ? `已取消「${label}」，还有 ${remains} 个答案框待处理` : `已取消「${label}」`, 'info', 2800)
}

function updateContent(doc: ContentDoc) {
  if (!draft.value) return
  draft.value.content = doc
  draft.value.text = docToPlainText(doc)
  dirty.value = true
}

function updateAnswer(value: string) {
  if (!draft.value) return
  draft.value.answer = value
  // 手动编辑按纯文本保存：文字在前，原有图片块保留为附图，避免悄悄丢图
  const figures = (draft.value.answerBlocks ?? []).filter((block): block is AnswerBlock & { type: 'image' } => block.type === 'image')
  draft.value.answerBlocks = figures.length ? [{ type: 'text', text: value }, ...figures] : undefined
  dirty.value = true
}

function updateAnswerImage(value: string) {
  if (!draft.value) return
  const next = value || undefined
  const hadBlocks = !!draft.value.answerBlocks?.length
  // 答案块里的裁剪坐标依赖原图，换图/删图后必须失效，避免按旧坐标截出错图
  if (next !== draft.value.answerImage) draft.value.answerBlocks = undefined
  draft.value.answerImage = next
  dirty.value = true
  if (hadBlocks) {
    toast(
      next === undefined
        ? '已移除答案原图，原有答案块（含插图）已清除'
        : '已更换答案原图，原有答案块（含插图定位）已清除，可重新识别',
      'warning',
      4600
    )
  }
}

function updateAnalysis(value: string) {
  if (!draft.value) return
  draft.value.analysis = value
  dirty.value = true
}

function updateKnowledge(value: string[]) {
  if (!draft.value) return
  draft.value.knowledge = value
  dirty.value = true
}

function updateQuestionType(value: string) {
  if (!draft.value) return
  draft.value.question_type = value
  dirty.value = true
}

function updateDifficulty(value: number) {
  if (!draft.value) return
  draft.value.difficulty = value
  dirty.value = true
}

function onQuestionTypeChange(event: Event) {
  updateQuestionType((event.target as HTMLSelectElement).value)
}

function onDifficultyChange(event: Event) {
  updateDifficulty(Number((event.target as HTMLSelectElement).value))
}

function requestLayout() {
  if (!draft.value) return
  if (hasDraftContent.value) {
    pendingLayout.value = true
    return
  }
  void runLayout()
}

function relayoutFromPaper() {
  requestLayout()
}

function openPaper() {
  if (!draft.value) return
  // 选择答案目标时，题目文档会挡住底部「仅存答案图 / 识别并填入」，先不让它打开
  if (activePending.value) {
    toast('正在选择答案目标，先完成或取消这次添加，再打开题目文档', 'warning', 3600)
    return
  }
  if (hasDraftContent.value) {
    // 打开文档时顺手整理：公式间距、被版面拆开的续行、挤在一行的选择题选项，
    // 都在这里一次性修正，保存后生效，不用逐段按 delete。
    const normalized = normalizeRecognizedDoc(draft.value.content!)
    if (normalized.changed) {
      draft.value.content = normalized.doc
      draft.value.text = docToPlainText(normalized.doc)
      dirty.value = true
      toast('已整理公式间距、断行与选项拆行，保存后生效', 'success', 2600)
    }
  }
  paperOpen.value = true
}

async function runLayout() {
  pendingLayout.value = false
  if (!draft.value) return
  if (!state.settings.ai.baseUrl.trim()) {
    toast('请先在「设置」中填写 AI 接口地址', 'warning')
    return
  }
  const question = draft.value
  layoutBusy.value = true
  layoutStatus.value = '正在准备高清题目图…'
  try {
    const recognitionImage = await buildLayoutImage(question)
    layoutStatus.value = '正在请求视觉模型识别…'
    const result = await recognizeQuestionLayout(state.settings.ai, recognitionImage)
    if (!draft.value || draft.value.id !== question.id) return
    draft.value.content = result.content
    draft.value.text = result.text
    dirty.value = true
    const summary = `${result.mathCount} 个公式、${result.figureCount} 个图形`
    if (result.warnings.length) {
      const detail = result.warnings.slice(0, 2).join('；')
      toast(`结构化完成：${summary}。需人工确认：${detail}`, 'warning', 6200)
    } else {
      toast(`结构化完成：${summary}，请对照原图校对`, 'success', 3800)
    }
  } catch (error) {
    toast('结构化识别失败：' + ((error as Error).message || '未知错误'), 'error', 6200)
  } finally {
    layoutBusy.value = false
    layoutStatus.value = ''
  }
}

function startBatchLayout() {
  if (batchLayout.running) {
    toast('已有识别任务进行中，请等待完成或先停止', 'info')
    return
  }
  if (!state.settings.ai.baseUrl.trim()) {
    toast('请先在「设置」中填写 AI 接口地址', 'warning')
    return
  }
  if (!unrecognizedQuestions.value.length) {
    toast('当前筛选结果里没有未识别的题目', 'info')
    return
  }
  pendingBatch.value = true
}

async function runBatchLayout() {
  pendingBatch.value = false
  if (batchLayout.running) return
  await flushDraft(true)
  const targets = [...unrecognizedQuestions.value]
  if (!targets.length) return
  const started = startBatchRecognition(
    targets.map((q) => q.id),
    { withKnowledge: batchKnowledge.value, withAnalysis: batchAnalysis.value }
  )
  if (!started) toast('已有识别任务进行中，请等待完成或先停止', 'info')
}

async function confirmDelete() {
  if (!pendingDelete.value) return
  const id = pendingDelete.value.id
  await deleteQuestion(id)
  if (ui.activeQuestionId === id) {
    ui.activeQuestionId = null
    draft.value = null
    dirty.value = false
  }
  pendingDelete.value = null
  paperOpen.value = false
  toast('已删除该题目', 'success')
}

function onKeydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    if (draft.value && ui.view === 'bank') {
      event.preventDefault()
      void saveDraft()
    }
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  validatePendingAnswer()
  const pendingId = ui.pendingPaperId
  if (pendingId == null) return
  ui.pendingPaperId = null
  const question = state.questions.find((q) => q.id === pendingId)
  if (!question) return
  await openQuestion(question)
  openPaper()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (dirty.value) void flushDraft(true)
})
</script>

<template>
  <div class="view" :class="{ 'answer-picking': !!activePending }">
    <div class="bank-main">
      <div class="filter-bar">
        <div class="filter-row">
          <div class="search-box">
            <Search :size="15" class="search-icon" />
            <input v-model="keyword" class="search-input" placeholder="搜索题干、答案、知识点、试卷标题…" />
            <button v-if="keyword" class="clear-btn" @click="keyword = ''"><X :size="13" /></button>
          </div>

          <select v-model="filterStudent" class="select filter-select" style="width: 124px">
            <option value="">全部学员</option>
            <option v-for="s in studentOptions" :key="s.id" :value="String(s.id)">{{ s.name }}</option>
          </select>
          <select v-model="filterSubject" class="select filter-select">
            <option value="">全部学科</option>
            <option v-for="s in subjectOptions" :key="s">{{ s }}</option>
          </select>
          <select v-model="filterGrade" class="select filter-select">
            <option value="">全部年级</option>
            <option v-for="g in gradeOptions" :key="g">{{ g }}</option>
          </select>
          <select v-model="filterYear" class="select filter-select">
            <option value="">全部年份</option>
            <option v-for="y in years" :key="y" :value="String(y)">{{ y }} 年</option>
          </select>
          <select v-model="filterType" class="select filter-select">
            <option value="">全部题型</option>
            <option v-for="t in QUESTION_TYPES" :key="t">{{ t }}</option>
          </select>

          <div class="toolbar-spacer" />

          <button class="btn btn-sm" :disabled="!filtered.length" @click="selectAllVisible"><Check :size="13" /> 全选结果</button>
          <button class="btn btn-sm" :disabled="!filtered.length" title="反选全部筛选结果，不只当前页" @click="invertVisibleSelection">反选结果</button>
          <button v-if="ui.exportIds.length" class="btn btn-ghost btn-sm" @click="clearSelection">取消全选</button>
          <button
            class="btn btn-sm"
            :disabled="!pendingExportQuestions.length"
            title="一键导出当前学员所有未掌握和半懂的错题"
            @click="goExportPending"
          >
            <FileDown :size="13" /> 导出未掌握/半懂 ({{ pendingExportQuestions.length }})
          </button>
          <button class="btn btn-primary btn-sm" :disabled="!ui.exportIds.length" @click="goExport">
            导出所选 {{ ui.exportIds.length ? `(${ui.exportIds.length})` : '' }}
            <ArrowRight :size="13" />
          </button>
        </div>

        <div class="filter-row">
          <select v-model="filterKnowledge" class="select filter-select" style="width: 126px">
            <option value="">全部知识点</option>
            <option v-for="k in knowledgeOptions" :key="k">{{ k }}</option>
          </select>
          <select v-model="filterErrorTag" class="select filter-select" style="width: 118px">
            <option value="">全部错因</option>
            <option v-for="t in errorTagOptions" :key="t">{{ t }}</option>
          </select>
          <select v-model="filterMastery" class="select filter-select" style="width: 108px">
            <option value="">全部掌握度</option>
            <option value="0">未掌握</option>
            <option value="1">半懂</option>
            <option value="2">已掌握</option>
          </select>
          <select v-model="filterDifficulty" class="select filter-select" style="width: 104px">
            <option value="">全部难度</option>
            <option v-for="(label, level) in DIFFICULTY_LABELS" :key="level" :value="String(level)">{{ level }} · {{ label }}</option>
          </select>
          <select v-model="filterPaper" class="select filter-select" style="width: 148px">
            <option value="">全部出处</option>
            <option value="detached">独立错题（已脱离试卷）</option>
            <option v-for="p in state.papers" :key="p.id" :value="String(p.id)">{{ p.title }}</option>
          </select>
          <select v-model="sortBy" class="select filter-select" style="width: 116px">
            <option value="new">最新优先</option>
            <option value="order">按录入顺序（旧→新）</option>
            <option value="difficulty">难度从高到低</option>
          </select>
          <button v-if="hasFilters" class="btn btn-ghost btn-sm" @click="resetFilters"><RotateCcw :size="12" /> 重置筛选</button>
          <button class="btn btn-sm" :disabled="batchLayout.running" @click="quickOpen = true">
            <ClipboardPaste :size="12" /> 截图入库
          </button>
          <button class="btn btn-sm btn-ai" :disabled="batchLayout.running || !unrecognizedQuestions.length" @click="startBatchLayout">
            <Loader2 v-if="batchLayout.running" :size="12" class="spin" />
            <Sparkles v-else :size="12" />
            {{ batchLayout.running ? `识别中 ${batchLayout.done}/${batchLayout.total}` : `一键识别 (${unrecognizedQuestions.length})` }}
          </button>
          <button v-if="batchLayout.running" class="btn btn-ghost btn-sm" @click="requestStopBatchRecognition">
            <X :size="12" /> 停止
          </button>

          <div class="toolbar-spacer" />
          <template v-if="ui.exportIds.length">
            <button class="btn btn-sm" title="把所选题目全部标为已掌握" @click="markMastered">
              <Check :size="12" /> 标记已掌握
            </button>
            <button class="btn btn-sm btn-ai" title="把所选题目统一设为未掌握 / 半懂 / 已掌握" @click="lessonJudgeOpen = true">
              <Sparkles :size="12" /> 批量设掌握度
            </button>
            <button class="btn btn-sm" @click="openSubjectModal"><Tag :size="12" /> 设置科目</button>
            <button class="btn btn-sm" title="把所选题目统一设为同一学年 / 学期" @click="openGradeModal">
              <GraduationCap :size="12" /> 设置年级
            </button>
            <select class="select filter-select" style="width: 116px" value="" @change="onBulkTag">
              <option value="">批量打错因…</option>
              <option v-for="t in errorTagOptions" :key="t" :value="t">{{ t }}</option>
            </select>
          </template>
          <div v-if="ui.exportIds.length" class="selection-chip">
            已选 <strong>{{ ui.exportIds.length }}</strong> 道题
            <button class="chip-remove" @click="clearSelection"><X :size="11" /></button>
          </div>
        </div>
      </div>

      <div class="list-header">
        <div class="hint">
          共 <strong style="color: var(--text)">{{ filtered.length }}</strong> 道题
          <span v-if="ui.exportIds.length"> · 已选 {{ ui.exportIds.length }} 道</span>
        </div>
        <div class="list-tools">
          <div v-if="batchLayout.running" class="hint" style="display: flex; align-items: center; gap: 6px">
            <Loader2 :size="12" class="spin" /> 正在识别 {{ batchLayout.current || '…' }}（{{ batchLayout.done }}/{{ batchLayout.total }}）
          </div>
          <div v-else-if="filtered.length" class="hint">第 {{ (pageIndex - 1) * pageSize + 1 }}–{{ Math.min(pageIndex * pageSize, filtered.length) }} 条</div>
          <LayoutSwitch v-model="layoutCols" :effective="gridCols" />
        </div>
      </div>

      <div class="bank-content">
        <div v-if="!state.questions.length" class="empty">
          <div class="empty-icon"><Filter :size="24" /></div>
          <div class="empty-title">题库是空的</div>
          <div class="empty-desc">导入一份 PDF 或 Word 试卷并完成题目切割后，题目会自动进入这里，可检索、编辑与导出。</div>
          <button class="btn btn-primary" @click="ui.view = 'import'">去导入试卷</button>
        </div>

        <div v-else-if="!filtered.length" class="empty">
          <div class="empty-icon"><Search :size="24" /></div>
          <div class="empty-title">没有匹配的题目</div>
          <div class="empty-desc">尝试更换关键词，或减少筛选条件。</div>
          <button class="btn" @click="resetFilters"><RotateCcw :size="14" /> 重置筛选</button>
        </div>

        <div v-else ref="gridEl" class="q-grid layout-grid" :class="gridClass" :style="gridStyle">
          <div
            v-for="question in paged"
            :key="question.id"
            class="q-card"
            :class="{
              selected: ui.exportIds.includes(question.id),
              editing: !activePending && ui.activeQuestionId === question.id,
              'answer-target': !!activePending && answerPickTargetId === question.id,
              'no-thumb': !question.image
            }"
            @click="onQuestionCardClick(question)"
          >
            <div class="q-thumb">
              <img v-if="question.image" :src="question.image" loading="lazy" />
              <div class="q-check" @click.stop="toggleSelect(question.id)">
                <Check v-if="ui.exportIds.includes(question.id)" :size="13" />
              </div>
              <div class="q-thumb-index">{{ questionLabelOf(question) }}</div>
            </div>
            <div class="q-body">
              <div class="q-text" v-html="cardTextHtml(question.text)"></div>
              <div class="q-meta">
                <span class="badge" :class="TYPE_BADGE_CLASS[question.question_type] || 'badge-gray'">{{ question.question_type }}</span>
                <span class="chip">
                  <Star :size="10" /> 难度 {{ question.difficulty }}
                </span>
                <span v-if="question.knowledge.length" class="chip">
                  <Tag :size="10" /> {{ question.knowledge[0] }}{{ question.knowledge.length > 1 ? ` +${question.knowledge.length - 1}` : '' }}
                </span>
                <span v-if="hasAnswerContent(question)" class="badge badge-amber" :title="answerSourceLabel(question)">
                  {{ isImageOnlyAnswer(question) ? '图片答案' : '已有答案' }}
                </span>
                <button
                  type="button"
                  class="mastery-badge is-clickable"
                  :class="MASTERY_META[question.mastery]?.className"
                  title="点击切换掌握度（未掌握 → 半懂 → 已掌握）"
                  @click.stop="cycleMastery(question)"
                >
                  {{ MASTERY_META[question.mastery]?.label ?? '未掌握' }}
                </button>
                <span
                  v-if="question.error_tags.length"
                  class="chip err-chip"
                  :title="question.error_tags.join('、')"
                >
                  {{ question.error_tags[0] }}{{ question.error_tags.length > 1 ? ` +${question.error_tags.length - 1}` : '' }}
                </span>
                <span
                  v-if="!contextOfQuestion(question).subject.trim()"
                  class="badge badge-gray"
                  title="该题没有学科信息，可编辑题目来源补填"
                >
                  未设学科
                </span>
              </div>
              <div class="q-source">{{ sourceLine(question) }}</div>
            </div>
          </div>
        </div>

        <div v-if="totalPages > 1" class="pager">
          <button class="btn btn-sm" :disabled="pageIndex <= 1" @click="pageIndex = Math.max(1, pageIndex - 1)"><ChevronLeft :size="13" /> 上一页</button>
          <span class="hint">第 {{ pageIndex }} / {{ totalPages }} 页</span>
          <button class="btn btn-sm" :disabled="pageIndex >= totalPages" @click="pageIndex = Math.min(totalPages, pageIndex + 1)">下一页 <ChevronRight :size="13" /></button>
        </div>
      </div>
    </div>

    <aside class="inspector">
      <div v-if="!draft" class="empty" style="padding: 60px 16px">
        <div class="empty-icon"><Brain :size="22" /></div>
        <div class="empty-title">题目编辑面板</div>
        <div class="empty-desc">从左侧选择一道题目，可将题目结构化为「文字 + 公式 + 图形」，校对后可在题目文档中完善答案、知识点与解析。</div>
      </div>

      <template v-else>
        <div class="editor-head">
          <div style="min-width: 0">
            <div style="font-size: 13px; font-weight: 650; display: flex; align-items: center; gap: 6px">
              {{ draft ? questionLabelOf(draft) : '' }}
              <span v-if="dirty" class="badge badge-amber">未保存</span>
            </div>
            <div class="hint" style="margin-top: 3px">{{ sourceLine(draft) }}</div>
          </div>
          <button class="btn btn-primary btn-sm" :disabled="saving || !dirty" @click="saveDraft()">
            <Loader2 v-if="saving" :size="12" class="spin" />
            <Save v-else :size="12" /> 保存
          </button>
        </div>

        <div class="content-pane">
          <div v-if="draft.image" class="editor-image" title="点击放大查看" @click="imagePreview = draft.image">
            <img :src="draft.image" alt="题目原图" />
          </div>
          <div v-else class="editor-image-placeholder">暂无题目原图</div>

          <div class="content-toolbar">
            <div class="hint">
              <template v-if="hasDraftContent">
                {{ contentStats?.paragraphs }} 段 · {{ contentStats?.math }} 公式 · {{ contentStats?.figures }} 图形
                <span v-if="contentStats?.unresolved"> · {{ contentStats?.unresolved }} 个待确认</span>
              </template>
              <template v-else>图片题 · 尚未识别文字</template>
            </div>
            <div class="content-toolbar-actions">
              <button class="btn btn-primary btn-sm" @click="openPaper">
                <Maximize2 :size="12" /> 打开题目文档
              </button>
            </div>
          </div>

          <div v-if="hasDraftContent" class="paper-mini" @click="openPaper">
            <ContentEditor :model-value="editorContent" variant="paper" readonly />
          </div>
          <div v-else class="content-empty" @click="openPaper">
            <div style="font-size: 13px; font-weight: 600">还没有题目文档内容</div>
            <div class="hint">打开文档后点「AI识别」生成，也可以直接在文档中编辑。</div>
          </div>
          <div class="hint" style="margin-top: 6px">AI 识别、校对与参考答案都在题目文档中完成。</div>
        </div>

        <div class="inspector-attrs">
          <div class="inspector-attrs-title">题目属性</div>
          <label class="inspector-attr">
            <span>科目</span>
            <SubjectInput
              v-model="subjectDraft"
              compact
              :options="subjectCandidates"
              placeholder="例如：物理，留空为未设学科"
              @commit="onSubjectCommit"
            />
          </label>
          <label class="inspector-attr">
            <span>年级</span>
            <GradeSelect
              :model-value="contextOfQuestion(draft).grade"
              class="select"
              allow-empty
              empty-label="未设置年级"
              @update:model-value="onGradeChange"
            />
          </label>
          <label class="inspector-attr">
            <span>题型</span>
            <select class="select" :value="draft.question_type" @change="onQuestionTypeChange">
              <option v-for="type in QUESTION_TYPES" :key="type" :value="type">{{ type }}</option>
            </select>
          </label>
          <label class="inspector-attr">
            <span>难度</span>
            <select class="select" :value="draft.difficulty" @change="onDifficultyChange">
              <option v-for="level in 5" :key="level" :value="level">{{ level }} · {{ DIFFICULTY_LABELS[level] }}</option>
            </select>
          </label>

          <div class="inspector-attr-block">
            <span class="inspector-attr-label">掌握度</span>
            <div class="mastery-toggle">
              <button
                class="mastery-btn"
                :class="{ active: draft.mastery === 0 }"
                @click="setMastery(0)"
              >未掌握</button>
              <button
                class="mastery-btn"
                :class="{ active: draft.mastery === 1 }"
                @click="setMastery(1)"
              >半懂</button>
              <button
                class="mastery-btn"
                :class="{ active: draft.mastery === 2 }"
                @click="setMastery(2)"
              >已掌握</button>
            </div>
          </div>

          <div class="inspector-attr-block">
            <span class="inspector-attr-label">错因</span>
            <div class="tag-picker">
              <button
                v-for="tag in errorTagOptions"
                :key="tag"
                type="button"
                class="tag-btn"
                :class="{ active: draft.error_tags.includes(tag) }"
                @click="toggleErrorTag(tag)"
              >
                {{ tag }}
              </button>
            </div>
          </div>

          <div class="inspector-attr-block">
            <span class="inspector-attr-label">来源与记录</span>
            <div class="hint" style="line-height: 1.8">
              {{ sourceLine(draft) }}<br />
              {{ contextOfQuestion(draft).subject || '未设学科' }} · {{ contextOfQuestion(draft).exam_date || '无日期' }} ·
              累计做错 {{ draft.wrong_count }} 次<br />
              <template v-if="draft.mastery === 2 && draft.mastered_at">
                已掌握（{{ draft.mastered_at }}）
              </template>
              <template v-else-if="draft.last_wrong_at">
                最近出错：{{ draft.last_wrong_at }}
              </template>
            </div>
          </div>
        </div>

        <div class="editor-actions">
          <button class="btn btn-primary btn-sm" title="把这道题批量设置到其他学员的错题本（复用内容与图片，不重新录题）" @click="openShareDialog">
            <UserPlus :size="13" /> 设置到其他学员
          </button>
          <button class="btn btn-danger btn-sm" @click="pendingDelete = draft"><Trash2 :size="13" /> 删除题目</button>
          <span class="hint" style="margin-left: auto"><span class="kbd">Ctrl</span> + <span class="kbd">S</span> 保存</span>
        </div>
      </template>
    </aside>

    <AppModal v-if="lessonJudgeOpen" title="批量设置掌握度" :z-index="95" @close="lessonJudgeOpen = false">
      <template #description>
        对已选 {{ ui.exportIds.length }} 道题统一设置掌握状态。如需按纸质卷题号逐题登记，可在「导出与登记 → 重做单登记」中操作。
      </template>
      <div class="judge-grid">
        <button class="judge-btn ok" :disabled="judging" @click="applyBulkMastery(2)">
          <strong>已掌握</strong>
          <span>标为已掌握，记录攻克日期</span>
        </button>
        <button class="judge-btn half" :disabled="judging" @click="applyBulkMastery(1, true)">
          <strong>半懂</strong>
          <span>标为半懂，累计错次 +1</span>
        </button>
        <button class="judge-btn bad" :disabled="judging" @click="applyBulkMastery(0, true)">
          <strong>未掌握</strong>
          <span>标为未掌握，累计错次 +1</span>
        </button>
      </div>
      <template #actions>
        <button class="btn" @click="lessonJudgeOpen = false">取消</button>
      </template>
    </AppModal>

    <AppModal v-if="subjectModal" title="设置所选题目的科目" :z-index="95" @close="subjectModal = false">
      <template #description>
        将作用于已选的 {{ ui.exportIds.length }} 道题。只改这些题目自身的科目快照，不影响所属试卷与其他同卷题目。
      </template>
      <div class="field">
        <label class="label">科目</label>
        <SubjectInput
          v-model="bulkSubject"
          :options="subjectCandidates"
          chips
          placeholder="例如：物理；留空表示清除科目"
        />
      </div>
      <div class="hint" style="margin-top: 10px; line-height: 1.7">
        留空后点「应用」等同于清除科目，题目会显示为「未设学科」。整份试卷的学科若有误，请到「录入」页编辑试卷，以免同卷题目被逐个改乱。
      </div>
      <template #actions>
        <button class="btn" @click="subjectModal = false">取消</button>
        <button class="btn" :disabled="!bulkSubject.trim()" @click="applySubjectToSelected('')">清除科目</button>
        <button class="btn btn-primary" @click="applySubjectToSelected(bulkSubject)">
          <Tag :size="14" /> 应用到所选 ({{ ui.exportIds.length }})
        </button>
      </template>
    </AppModal>

    <AppModal v-if="gradeModal" title="设置所选题目的年级" :z-index="95" @close="gradeModal = false">
      <template #description>
        将作用于已选的 {{ ui.exportIds.length }} 道题。只改这些题目自身的年级快照，不影响所属试卷与其他同卷题目。
      </template>
      <div class="field">
        <label class="label">年级</label>
        <GradeSelect v-model="bulkGrade" class="select" allow-empty empty-label="未设置年级" />
      </div>
      <div class="hint" style="margin-top: 10px; line-height: 1.7">
        年级区分上/下学期（如「高一上」「高一下」）。整份试卷的年级若有误，也可到「录入」页编辑试卷。
      </div>
      <template #actions>
        <button class="btn" @click="gradeModal = false">取消</button>
        <button class="btn btn-primary" @click="applyGradeToSelected(bulkGrade)">
          <GraduationCap :size="14" /> 应用到所选 ({{ ui.exportIds.length }})
        </button>
      </template>
    </AppModal>

    <AppModal v-if="pendingDelete" title="删除这道题目？" @close="pendingDelete = null">
      <template #description>题目图片与文字记录将被移除，无法恢复。</template>
      <div class="hint" v-html="snippetHtml(pendingDelete.text || '（无文字）')"></div>
      <template #actions>
        <button class="btn" @click="pendingDelete = null">取消</button>
        <button class="btn btn-danger" @click="confirmDelete"><Trash2 :size="14" /> 确认删除</button>
      </template>
    </AppModal>

    <AppModal v-if="pendingLayout" title="重新识别这道题？" :z-index="95" @close="pendingLayout = false">
      <template #description>当前的结构化内容会被新的识别结果覆盖，原图与答案不受影响。</template>
      <template #actions>
        <button class="btn" @click="pendingLayout = false">取消</button>
        <button class="btn btn-primary" @click="runLayout"><Sparkles :size="14" /> 重新识别</button>
      </template>
    </AppModal>

    <AppModal v-if="pendingBatch" title="一键识别未识别的题目？" @close="pendingBatch = false">
      <template #description>
        将对当前筛选结果中 {{ unrecognizedQuestions.length }} 道未识别题目逐题调用视觉模型生成题目文档，已识别的题目会自动跳过，可随时停止。
      </template>
      <div class="batch-options">
        <label class="batch-option">
          <input v-model="batchKnowledge" type="checkbox" />
          <span>
            <strong>同时生成知识点</strong>
            <em>识别后调用 AI 推荐知识点，并写入题目与知识点库</em>
          </span>
        </label>
        <label class="batch-option">
          <input v-model="batchAnalysis" type="checkbox" />
          <span>
            <strong>同时生成题目理解</strong>
            <em>识别后调用 AI 生成题目理解，便于备课与讲解</em>
          </span>
        </label>
      </div>
      <template #actions>
        <button class="btn" @click="pendingBatch = false">取消</button>
        <button class="btn btn-primary" @click="runBatchLayout"><Sparkles :size="14" /> 开始识别</button>
      </template>
    </AppModal>

    <QuickShotDialog v-if="quickOpen" @close="quickOpen = false" />

    <div v-if="activePending" class="answer-pick-bar">
      <div class="answer-pick-main">
        <div class="answer-pick-mode">
          <Sparkles :size="13" />
          正在为 <span class="answer-pick-tag">{{ activePendingLabel }}</span> 选择题目
          <span class="answer-pick-source">
            第 {{ activePending.region.page }} 页 · 「{{ answerPickPaper?.title || '已删除的试卷' }}」
          </span>
          <span v-if="ui.pendingAnswers.length > 1" class="answer-pick-count">共 {{ ui.pendingAnswers.length }} 个答案框待处理</span>
        </div>
        <div v-if="answerPickBusy" class="answer-pick-progress">
          <Loader2 :size="13" class="spin" />
          <span>{{ answerPickStep || '正在处理…' }}</span>
        </div>
        <div v-else-if="answerPickError" class="answer-pick-error">{{ answerPickError }}</div>
        <div v-else class="answer-pick-target">
          <span v-if="answerPickSummaryHtml" v-html="answerPickSummaryHtml"></span>
          <template v-else>点击下方任意题目卡片，选中要填入答案的题目</template>
        </div>
        <div v-if="!answerPickBusy" class="answer-pick-tip">
          存图不调用 AI，答案按原图保存；识别可稍后在题目文档中再做。
        </div>
      </div>
      <div class="answer-pick-actions">
        <button class="btn btn-ghost btn-sm" :disabled="answerPickBusy" @click="cancelAnswerPick">取消</button>
        <button
          class="btn btn-sm"
          :disabled="!answerPickTargetId || answerPickBusy"
          title="跳过识别，直接把框选区域的原图存为答案（不消耗 AI）"
          @click="startAnswerImageSave"
        >
          <Check v-if="!answerPickBusy" :size="13" />
          仅存答案图
        </button>
        <button class="btn btn-primary btn-sm" :disabled="!answerPickTargetId || answerPickBusy" @click="startAnswerFill">
          <Loader2 v-if="answerPickBusy" :size="13" class="spin" />
          <Sparkles v-else :size="13" />
          识别并填入
        </button>
      </div>
    </div>

    <AppModal v-if="answerOverwriteTarget" title="覆盖已有答案？" :z-index="95" @close="answerOverwriteTarget = null">
      <template #description>
        <template v-if="answerOverwriteMode === 'image'">
          「{{ answerOverwriteLabel }}」已有参考答案，保存的答案原图将替换原有文字/结构化答案（之后按图片展示）。
        </template>
        <template v-else>
          「{{ answerOverwriteLabel }}」已有参考答案，识别结果将覆盖原答案。
        </template>
      </template>
      <div class="hint" v-html="snippetHtml(answerOverwriteTarget.text || '（无题干文字）')"></div>
      <template #actions>
        <button class="btn" @click="answerOverwriteTarget = null">取消</button>
        <button
          v-if="answerOverwriteMode === 'image'"
          class="btn btn-primary"
          @click="confirmAnswerOverwrite"
        >
          <Check :size="14" /> 覆盖并保存图片
        </button>
        <button v-else class="btn btn-primary" @click="confirmAnswerOverwrite">
          <Sparkles :size="14" /> 覆盖并识别
        </button>
      </template>
    </AppModal>

    <AppModal v-if="shareOpen && draft" title="把这道题设置到其他学员" :width="560" :z-index="95" @close="closeShareDialog">
      <template #description>
        复用这道题的题干、选项、图片、答案、解析、知识点与题型 / 难度 / 错因；图片直接共用原图文件，不重复占用空间；
        各学员独立记录掌握度（新加入从「未掌握」开始）。已拥有该题的学员会自动跳过。
      </template>

      <template v-if="shareResults">
        <div class="share-summary">
          <span class="share-pill is-success">成功 {{ shareSummary.success }}</span>
          <span class="share-pill is-skipped">跳过 {{ shareSummary.skipped }}</span>
          <span class="share-pill is-failed">失败 {{ shareSummary.failed }}</span>
        </div>
        <div class="share-result-list">
          <div v-for="item in shareResults" :key="item.studentId" class="share-result-row" :class="`is-${item.status}`">
            <span class="share-result-flag">{{ shareStatusLabel(item.status) }}</span>
            <span class="share-result-name">{{ item.studentName }}</span>
            <span class="share-result-reason" :title="item.reason">{{ item.reason }}</span>
          </div>
        </div>
        <div class="hint" style="margin-top: 10px; line-height: 1.7">
          跳过的学员已经拥有这道题（原题或之前设置过的副本），不会重复添加；失败的学员可点「重试失败项」。
        </div>
      </template>

      <template v-else>
        <div class="share-toolbar">
          <span class="hint">选择要设置的学员（已选 {{ shareStudentIds.length }}/{{ shareCandidates.length }}）</span>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="!shareCandidates.length"
            @click="toggleShareAll"
          >
            {{ shareStudentIds.length && shareStudentIds.length === shareCandidates.length ? '取消全选' : '全选' }}
          </button>
        </div>
        <div v-if="shareCandidates.length" class="share-student-list">
          <label
            v-for="student in shareCandidates"
            :key="student.id"
            class="share-student-row"
            :class="{ checked: shareStudentIds.includes(student.id) }"
          >
            <input
              type="checkbox"
              :checked="shareStudentIds.includes(student.id)"
              @change="toggleShareStudent(student.id)"
            />
            <span class="share-student-name">{{ student.name }}</span>
            <span class="share-student-meta">{{ student.grade || '未设年级' }}{{ student.archived ? ' · 已归档' : '' }}</span>
            <span v-if="shareOwnedBy(student.id)" class="badge badge-amber">已拥有</span>
          </label>
        </div>
        <div v-else class="hint" style="padding: 10px 0">还没有其他学员，请先到「学员」页添加。</div>
        <div class="hint" style="margin-top: 10px; line-height: 1.7">
          标有「已拥有」的学员提交后会记为「跳过」；新加入的题目掌握度从「未掌握」开始、做错次数记 1 次，之后各自独立统计。
        </div>
      </template>

      <template #actions>
        <template v-if="shareResults">
          <button v-if="shareSummary.failed" class="btn" :disabled="shareBusy" @click="retryShareFailed">
            重试失败项（{{ shareSummary.failed }}）
          </button>
          <button class="btn btn-primary" @click="closeShareDialog">完成</button>
        </template>
        <template v-else>
          <button class="btn" :disabled="shareBusy" @click="closeShareDialog">取消</button>
          <button class="btn btn-primary" :disabled="!shareStudentIds.length || shareBusy" @click="applyShare">
            <Loader2 v-if="shareBusy" :size="14" class="spin" />
            <UserPlus v-else :size="14" />
            {{ shareBusy ? '正在设置…' : `设置到 ${shareStudentIds.length} 位学员` }}
          </button>
        </template>
      </template>
    </AppModal>

    <QuestionPaperView
      v-if="paperOpen && draft"
      :model-value="editorContent"
      :image="paperImage"
      :title="paperTitle"
      :dirty="dirty"
      :answer="draft.answer"
      :answer-blocks="draft.answerBlocks || []"
      :answer-image="draft.answerImage || ''"
      :analysis="draft.analysis"
      :knowledge="draft.knowledge"
      :ai-busy="aiBusy"
      :answer-recognizing="answerRecognizing"
      :recognizing="layoutBusy"
      :recognize-status="layoutStatus"
      @update:model-value="updateContent"
      @update:answer="updateAnswer"
      @update:answer-image="updateAnswerImage"
      @update:analysis="updateAnalysis"
      @update:knowledge="updateKnowledge"
      @recognize-answer="recognizeAnswerFromImage"
      @ai="runAi"
      @save="saveDraft()"
      @relayout="relayoutFromPaper"
      @close="paperOpen = false"
    />

    <AppModal v-if="imagePreview" title="题目图片预览" :width="720" @close="imagePreview = ''">
      <img :src="imagePreview" style="width: 100%; border-radius: 8px; border: 1px solid var(--border)" />
    </AppModal>
  </div>
</template>

<style scoped src="./BankView.css"></style>