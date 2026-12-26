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
  removePendingAnswer,
  setLayoutCols,
  setQuestionMastery,
  setQuestionsMastery,
  state,
  ui,
  updateQuestion,
  type PendingAnswer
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
import { answerTag, questionTag, quickTag, subjectName } from '../utils/label'
import { answerSourceLabel, hasAnswerContent, isImageOnlyAnswer } from '../utils/answer'
import { compressImage } from '../utils/image'
import { invertIdSelection, selectAllIds, toggleIdSelection } from '../utils/selection'
import { sortBankQuestions, type BankSortMode } from '../utils/questionOrder'
import { COMMON_SUBJECTS, DIFFICULTY_LABELS, MASTERY_META, QUESTION_TYPES, TYPE_BADGE_CLASS, DEFAULT_ERROR_TAGS, gradeRank, type AnswerBlock, type ContentDoc, type LayoutCols, type Mastery, type Question } from '../types'

const keyword = ref(ui.bankKeyword || '')
const filterSubject = ref('')
const filterGrade = ref('')
const filterYear = ref('')
const filterType = ref('')
const filterDifficulty = ref('')
const filterKnowledge = ref('')
const filterPaper = ref('')
/** 默认只看当前学员；选「全部学员」可跨学员检索 */
const filterStudent = ref(ui.activeStudentId == null ? '' : String(ui.activeStudentId))
const filterErrorTag = ref('')
const filterMastery = ref('')
const filterDetached = ref(false)
// 默认最新优先：刚录入的错题总在第一页最前面，不用翻到末尾找
const sortBy = ref<BankSortMode>('new')

const pageIndex = ref(1)
const pageSize = 24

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
/** 本课批量判定面板 */
const lessonJudgeOpen = ref(false)
const judging = ref(false)

/** 批量设置科目的面板与草稿值 */
const subjectModal = ref(false)
const bulkSubject = ref('')
/** 批量设置年级的面板与草稿值 */
const gradeModal = ref(false)
const bulkGrade = ref('')
/** 右侧属性面板的科目输入草稿：输入过程中不回写题库，失焦/回车才落盘 */
const subjectDraft = ref('')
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
const answerPickSummary = computed(() => {
  const question = answerPickTarget.value
  if (!question) return ''
  const line = (question.text || '').split('\n').map((item) => item.trim()).find(Boolean) || '（无题干文字）'
  return `${questionLabelOf(question)} · ${paperOf(question)?.title || '未关联试卷'} · ${line}`
})
const answerOverwriteLabel = computed(() =>
  answerOverwriteTarget.value ? questionLabelOf(answerOverwriteTarget.value) : ''
)

watch(draft, () => {
  if (!suppressDirty) dirty.value = true
}, { deep: true })

watch(keyword, (value) => {
  ui.bankKeyword = value
  pageIndex.value = 1
})

// 在「学员」页切换学员后，题库筛选跟着走，避免列表与顶栏数字对不上
watch(
  () => ui.activeStudentId,
  (id) => {
    filterStudent.value = id == null ? '' : String(id)
    pageIndex.value = 1
  }
)

watch(
  () => [ui.pendingAnswers.length, ui.activePendingAnswerId] as const,
  () => {
    answerPickTargetId.value = null
    validatePendingAnswer()
    // 进入选择态时收起题目文档，避免遮住底部操作栏
    if (ui.activePendingAnswerId != null) paperOpen.value = false
  }
)

/** 筛选项全部从题目快照派生 —— 删掉试卷后，这些选项依然完整 */
const years = computed(() =>
  Array.from(new Set(state.questions.map((q) => contextOfQuestion(q).exam_date.slice(0, 4)).filter(Boolean))).sort((a, b) =>
    b.localeCompare(a)
  )
)
const subjectOptions = computed(() =>
  Array.from(new Set(state.questions.map((q) => contextOfQuestion(q).subject.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, 'zh-CN')
  )
)
/** 科目输入建议：常用学科 + 学员报读科目 + 已有题目的学科（已用过的排前面） */
const subjectCandidates = computed(() =>
  Array.from(
    new Set(
      [
        ...subjectOptions.value,
        ...state.students.flatMap((s) => s.subjects ?? []),
        ...COMMON_SUBJECTS
      ]
        .map((item) => item.trim())
        .filter(Boolean)
    )
  )
)
const gradeOptions = computed(() =>
  Array.from(new Set(state.questions.map((q) => contextOfQuestion(q).grade.trim()).filter(Boolean))).sort(
    (a, b) => gradeRank(a) - gradeRank(b) || a.localeCompare(b, 'zh-CN')
  )
)
const knowledgeOptions = computed(() => Array.from(new Set(state.questions.flatMap((q) => q.knowledge))).sort((a, b) => a.localeCompare(b, 'zh-CN')))
const errorTagOptions = computed(() => {
  const used = state.questions.flatMap((q) => q.error_tags ?? [])
  return Array.from(new Set([...DEFAULT_ERROR_TAGS, ...used]))
})
const studentOptions = computed(() => state.students)

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const list = state.questions.filter((q) => {
    const ctx = contextOfQuestion(q)
    if (filterStudent.value && String(q.student_id ?? '') !== filterStudent.value) return false
    if (filterSubject.value && ctx.subject.trim() !== filterSubject.value) return false
    if (filterGrade.value && ctx.grade.trim() !== filterGrade.value) return false
    if (filterYear.value && !ctx.exam_date.startsWith(filterYear.value)) return false
    if (filterPaper.value) {
      if (filterPaper.value === 'detached') {
        if (q.paper_id != null) return false
      } else if (String(q.paper_id) !== filterPaper.value) {
        return false
      }
    }
    if (filterDetached.value && q.paper_id != null) return false
    if (filterType.value && q.question_type !== filterType.value) return false
    if (filterDifficulty.value && String(q.difficulty) !== filterDifficulty.value) return false
    if (filterKnowledge.value && !q.knowledge.includes(filterKnowledge.value)) return false
    if (filterErrorTag.value && !(q.error_tags ?? []).includes(filterErrorTag.value)) return false
    if (filterMastery.value && String(q.mastery) !== filterMastery.value) return false
    if (kw) {
      const haystack = [
        q.text,
        q.answer,
        q.question_type,
        q.knowledge.join(' '),
        (q.error_tags ?? []).join(' '),
        ctx.paper_title,
        ctx.subject,
        ctx.student_name
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(kw)) return false
    }
    return true
  })
  return sortBankQuestions(list, sortBy.value)
})

const totalPages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const paged = computed(() => filtered.value.slice((pageIndex.value - 1) * pageSize, pageIndex.value * pageSize))
const hasFilters = computed(
  () =>
    !!(
      keyword.value ||
      filterSubject.value ||
      filterGrade.value ||
      filterYear.value ||
      filterType.value ||
      filterDifficulty.value ||
      filterKnowledge.value ||
      filterPaper.value ||
      filterStudent.value ||
      filterErrorTag.value ||
      filterMastery.value ||
      filterDetached.value
    )
)
const unrecognizedQuestions = computed(() => filtered.value.filter((q) => !hasContentDoc(q.content)))

watch(filtered, () => {
  pageIndex.value = Math.min(pageIndex.value, totalPages.value)
})

// 新录入的题会排在「最新优先」第一位；题目数增加时回到第一页，
// 避免用户还停在第 N 页、看不到刚录的题
watch(
  () => state.questions.length,
  (next, prev) => {
    if (next > prev) pageIndex.value = 1
  }
)

watch(subjectOptions, (options) => {
  if (filterSubject.value && !options.includes(filterSubject.value)) filterSubject.value = ''
})

watch(gradeOptions, (options) => {
  if (filterGrade.value && !options.includes(filterGrade.value)) filterGrade.value = ''
})

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

function highlight(text: string): string {
  const kw = keyword.value.trim()
  if (!kw) return escapeHtml(text)
  const pattern = new RegExp(`(${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi')
  return escapeHtml(text).replace(pattern, '<mark>$1</mark>')
}

function snippet(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > 110 ? `${clean.slice(0, 110)}…` : clean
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

/** 当前筛选学员范围内所有「待攻克」（未掌握 + 半懂）题目，按最新优先排序 */
const pendingExportQuestions = computed(() => {
  const sid = filterStudent.value === '' ? null : Number(filterStudent.value)
  return state.questions
    .filter((q) => (sid == null ? true : q.student_id === sid) && q.mastery !== 2)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
})

/** 批量把选中的题标为已掌握 */
async function markMastered() {
  if (!ui.exportIds.length) return
  const count = await setQuestionsMastery(ui.exportIds, 2)
  if (draft.value && ui.exportIds.includes(draft.value.id)) {
    const latest = state.questions.find((q) => q.id === draft.value!.id)
    if (latest) {
      draft.value.mastery = latest.mastery
      draft.value.mastered_at = latest.mastered_at
    }
  }
  toast(`已把 ${count} 道题标记为已掌握`, 'success', 2600)
}

/** 批量设置掌握度（三档：未掌握 / 半懂 / 已掌握） */
async function applyBulkMastery(level: Mastery, countWrong = false): Promise<void> {
  const ids = [...ui.exportIds]
  if (!ids.length) return
  judging.value = true
  try {
    const updated = await setQuestionsMastery(ids, level, { countWrong })
    if (draft.value && ids.includes(draft.value.id)) {
      const latest = state.questions.find((q) => q.id === draft.value!.id)
      if (latest) {
        draft.value.mastery = latest.mastery
        draft.value.wrong_count = latest.wrong_count
        draft.value.last_wrong_at = latest.last_wrong_at
        draft.value.mastered_at = latest.mastered_at
      }
    }
    lessonJudgeOpen.value = false
    toast(`已把 ${updated} 道题设为「${MASTERY_META[level].label}」`, 'success', 2800)
  } finally {
    judging.value = false
  }
}

/** 卡片上一步点击循环切换掌握度：未掌握 → 半懂 → 已掌握 → 未掌握 */
async function cycleMastery(question: Question): Promise<void> {
  const next = (((question.mastery ?? 0) + 1) % 3) as Mastery
  await setQuestionMastery(question.id, next)
  if (draft.value?.id === question.id) {
    const latest = state.questions.find((q) => q.id === question.id)
    if (latest) {
      draft.value.mastery = latest.mastery
      draft.value.mastered_at = latest.mastered_at
    }
  }
  toast(`已标记为「${MASTERY_META[next].label}」`, 'success', 1600)
}

/** 批量打错因标签 */
async function tagSelected(tag: string) {
  if (!ui.exportIds.length) {
    toast('请先勾选题目', 'warning')
    return
  }
  for (const id of ui.exportIds) {
    const question = state.questions.find((q) => q.id === id)
    if (!question) continue
    if (question.error_tags.includes(tag)) continue
    await updateQuestion(id, { error_tags: [...question.error_tags, tag] })
  }
  toast(`已给 ${ui.exportIds.length} 道题打上「${tag}」`, 'success', 2600)
}

/** 切换单题掌握度 */
async function setMastery(level: Mastery) {
  const question = draft.value
  if (!question) return
  await setQuestionMastery(question.id, level)
  const latest = state.questions.find((q) => q.id === question.id)
  if (latest) {
    question.mastery = latest.mastery
    question.mastered_at = latest.mastered_at
  }
  toast(`已标记为「${MASTERY_META[level].label}」`, 'success', 2000)
}

/** 给当前题目增删一个错因标签 */
async function toggleErrorTag(tag: string) {
  const question = draft.value
  if (!question) return
  const next = question.error_tags.includes(tag)
    ? question.error_tags.filter((item) => item !== tag)
    : [...question.error_tags, tag]
  question.error_tags = next
  await updateQuestion(question.id, { error_tags: next })
}

/** 批量打错因：下拉选完立刻执行并复位 */
async function onBulkTag(event: Event) {
  const select = event.target as HTMLSelectElement
  const tag = select.value
  select.value = ''
  if (!tag) return
  await tagSelected(tag)
}

/** 打开批量设科目面板，预填第一道选中题的科目方便微调 */
function openSubjectModal() {
  if (!ui.exportIds.length) {
    toast('请先勾选题目', 'warning')
    return
  }
  const first = state.questions.find((q) => q.id === ui.exportIds[0])
  bulkSubject.value = first ? contextOfQuestion(first).subject : ''
  subjectModal.value = true
}

/** 把当前编辑中的题目拉回最新状态，避免右侧属性面板显示旧科目 */
function refreshDraftSource(ids: number[]): void {
  const current = draft.value
  if (!current || !ids.includes(current.id)) return
  const fresh = state.questions.find((q) => q.id === current.id)
  if (!fresh) return
  current.source = { ...fresh.source }
  subjectDraft.value = fresh.source.subject
}

/** 打开批量设年级面板，预填第一道选中题的年级方便微调 */
function openGradeModal() {
  if (!ui.exportIds.length) {
    toast('请先勾选题目', 'warning')
    return
  }
  const first = state.questions.find((q) => q.id === ui.exportIds[0])
  bulkGrade.value = first ? contextOfQuestion(first).grade.trim() : ''
  gradeModal.value = true
}

/**
 * 批量设置年级：只改所选题目自身的来源快照，不影响所属试卷与其他同卷题目。
 * 传入空字符串表示清除年级（回到「未设年级」）。
 */
async function applyGradeToSelected(grade: string): Promise<void> {
  const ids = [...ui.exportIds]
  if (!ids.length) return
  const value = grade.trim()
  let changed = 0
  for (const id of ids) {
    const question = state.questions.find((q) => q.id === id)
    if (!question) continue
    const ctx = contextOfQuestion(question)
    if (ctx.grade.trim() === value) continue
    await updateQuestion(id, { source: { ...ctx, grade: value } })
    changed += 1
  }
  refreshDraftSource(ids)
  gradeModal.value = false
  if (!changed) {
    toast('所选题目的年级没有变化', 'info', 2400)
    return
  }
  toast(
    value ? `已把 ${changed} 道题的年级设为「${value}」` : `已清除 ${changed} 道题的年级`,
    'success',
    2800
  )
}

/** 单题改年级：改完即落盘，不需要再点保存 */
async function onGradeChange(grade: string): Promise<void> {
  const question = draft.value
  if (!question) return
  const ctx = contextOfQuestion(question)
  if (ctx.grade.trim() === grade.trim()) return
  const source = { ...ctx, grade }
  question.source = source
  await updateQuestion(question.id, { source })
  toast(grade ? `年级已设为「${grade}」` : '已清除该题年级', 'success', 2000)
}

/**
 * 批量设置科目：只改所选题目自身的来源快照，不影响所属试卷与其他同卷题目。
 * 传入空字符串表示清除科目（回到「未设学科」）。
 */
async function applySubjectToSelected(subject: string): Promise<void> {
  const ids = [...ui.exportIds]
  if (!ids.length) return
  const value = subject.trim()
  let changed = 0
  for (const id of ids) {
    const question = state.questions.find((q) => q.id === id)
    if (!question) continue
    const ctx = contextOfQuestion(question)
    if (ctx.subject.trim() === value) continue
    // 先补齐来源快照再改科目：即使之后试卷被删，科目与分类也不会丢
    await updateQuestion(id, { source: { ...ctx, subject: value } })
    changed += 1
  }
  refreshDraftSource(ids)
  subjectModal.value = false
  if (!changed) {
    toast('所选题目的科目没有变化', 'info', 2400)
    return
  }
  toast(
    value ? `已把 ${changed} 道题的科目设为「${value}」` : `已清除 ${changed} 道题的科目`,
    'success',
    2800
  )
}

/** 单题改科目：改完即落盘，不需要再点保存 */
async function onSubjectCommit(value: string): Promise<void> {
  const question = draft.value
  if (!question) return
  const subject = value.trim()
  const ctx = contextOfQuestion(question)
  if (ctx.subject.trim() === subject) return
  const source = { ...ctx, subject }
  question.source = source
  subjectDraft.value = subject
  await updateQuestion(question.id, { source })
  toast(subject ? `科目已设为「${subject}」` : '已清除该题科目', 'success', 2000)
}

function resetFilters() {
  keyword.value = ''
  filterSubject.value = ''
  filterGrade.value = ''
  filterYear.value = ''
  filterType.value = ''
  filterDifficulty.value = ''
  filterKnowledge.value = ''
  filterPaper.value = ''
  filterStudent.value = ''
  filterErrorTag.value = ''
  filterMastery.value = ''
  filterDetached.value = false
  sortBy.value = 'new'
  pageIndex.value = 1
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

/** 一键选中当前学员所有未掌握和半懂的错题并前往导出 */
function goExportPending() {
  const list = pendingExportQuestions.value
  if (!list.length) {
    toast('当前没有未掌握或半懂的错题', 'info', 2600)
    return
  }
  ui.exportIds = list.map((q) => q.id)
  ui.exportTab = 'export'
  ui.view = 'export'
  toast(`已带入 ${list.length} 道待攻克错题（未掌握 + 半懂）`, 'success', 2400)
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
  draft.value = {
    ...question,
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
              <div class="q-text" v-html="question.text ? highlight(snippet(question.text)) : '<span style=\'color:#a2a9b8\'>（图片题 · 导出按原图排版）</span>'"></div>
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
      <div class="hint">{{ snippet(pendingDelete.text || '（无文字）') }}</div>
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
          {{ answerPickSummary || '点击下方任意题目卡片，选中要填入答案的题目' }}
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
      <div class="hint">{{ snippet(answerOverwriteTarget.text || '（无题干文字）') }}</div>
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

<style scoped>
.bank-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.filter-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px;
  background: #fff;
  border-bottom: 1px solid var(--border);
}
.filter-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.search-box {
  position: relative;
  width: 236px;
  flex-shrink: 0;
}
.search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-3);
}
.search-input {
  width: 100%;
  height: 32px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  padding: 0 26px 0 31px;
  font-size: 13px;
  outline: none;
  transition: border 0.15s, box-shadow 0.15s;
}
.search-input:focus {
  border-color: #a5a0f5;
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.12);
}
.clear-btn {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  border: 0;
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
  padding: 3px;
  border-radius: 4px;
}
.clear-btn:hover {
  background: #f0f2f8;
}
.filter-select {
  width: 96px;
  height: 32px;
  padding-top: 0;
  padding-bottom: 0;
  font-size: 12.5px;
}
.btn-ai {
  border-color: transparent;
  background: linear-gradient(135deg, #8b5cf6, #4f46e5);
  color: #fff;
  font-weight: 600;
  box-shadow: 0 3px 10px rgba(109, 40, 217, 0.32);
}
.btn-ai:hover:not(:disabled) {
  background: linear-gradient(135deg, #7c3aed, #4338ca);
  border-color: transparent;
}
.btn-ai:disabled {
  background: #eef0f7;
  color: var(--text-3);
  border-color: var(--border);
  box-shadow: none;
  opacity: 1;
}
.selection-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 9px;
  background: var(--accent-soft);
  border: 1px solid #d2d0fa;
  color: var(--accent-dark);
  border-radius: 999px;
  font-size: 11.5px;
}
.batch-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.batch-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fafbfe;
  cursor: pointer;
}
.batch-option:hover {
  border-color: #c9c4f7;
}
.batch-option input {
  flex-shrink: 0;
  margin: 2px 0 0;
  accent-color: #5b52ea;
}
.batch-option strong {
  display: block;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
}
.batch-option em {
  display: block;
  margin-top: 2px;
  color: var(--text-3);
  font-size: 11.5px;
  font-style: normal;
  line-height: 1.5;
}
.list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 18px 0;
}
.list-tools {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.bank-content {
  flex: 1;
  overflow: auto;
  padding: 12px 18px 24px;
  /* 预留滚动条宽度，避免「列数变多→出现滚动条→宽度变化→列数回退」的来回抖动 */
  scrollbar-gutter: stable;
}
.q-card.editing {
  border-color: #6366f1;
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.18);
}
.q-card.answer-target {
  border-color: #6366f1;
  background: var(--accent-soft);
  box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.22);
}
.view.answer-picking .bank-content {
  padding-bottom: 118px;
}
.answer-pick-bar {
  position: fixed;
  left: 50%;
  bottom: 18px;
  /* 高于题目文档遮罩（80），低于提示弹窗（95）：选择目标过程中始终可点 */
  z-index: 85;
  display: flex;
  align-items: center;
  gap: 16px;
  width: min(920px, calc(100vw - 48px));
  padding: 10px 14px;
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: 0 12px 32px rgba(20, 28, 48, 0.18);
  transform: translateX(-50%);
}
.answer-pick-main {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}
.answer-pick-mode {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--accent-dark);
}
.answer-pick-source {
  margin-left: 4px;
  overflow: hidden;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.answer-pick-tag {
  flex-shrink: 0;
  padding: 0 6px;
  font-size: 11.5px;
  line-height: 18px;
  color: #b45309;
  background: #fef3c7;
  border: 1px solid #f3d9a4;
  border-radius: 999px;
}
.answer-pick-count {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-3);
  white-space: nowrap;
}
.answer-pick-target {
  overflow: hidden;
  font-size: 12px;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.answer-pick-tip {
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.5;
}
.answer-pick-progress {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--accent);
}
.answer-pick-error {
  overflow: hidden;
  font-size: 12px;
  color: var(--danger);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.answer-pick-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}
.q-thumb-index {
  position: absolute;
  left: 7px;
  top: 7px;
  max-width: calc(100% - 14px);
  overflow: hidden;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.q-source {
  font-size: 11px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-top: 1px dashed #eef0f5;
  padding-top: 6px;
  margin-top: 2px;
}
.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 22px 0 8px;
}
.editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 12px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--border);
}
.editor-image {
  border: 1px solid var(--border);
  border-radius: 9px;
  background: #fafbfe;
  overflow: hidden;
  margin-bottom: 14px;
  cursor: zoom-in;
  max-height: 220px;
  display: flex;
  justify-content: center;
}
.editor-image img {
  max-width: 100%;
  max-height: 220px;
  width: auto;
  height: auto;
  object-fit: contain;
  object-position: top;
}
.editor-image-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  margin-bottom: 14px;
  border: 1px dashed var(--border);
  border-radius: 9px;
  background: #fafbfe;
  color: var(--text-3);
  font-size: 12px;
}
.content-pane {
  margin-bottom: 14px;
}
.content-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 18px 14px;
  border: 1px dashed var(--border-strong);
  border-radius: 9px;
  background: #fafbfe;
  cursor: pointer;
}
.content-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.content-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.paper-mini {
  position: relative;
  max-height: 340px;
  overflow: hidden;
  padding: 12px 14px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 9px;
  cursor: zoom-in;
  --paper-base-size: 12px;
  --paper-line-height: 1.7;
}
.paper-mini :deep(.content-editor) {
  pointer-events: none;
}
.paper-mini::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 44px;
  background: linear-gradient(to bottom, rgba(255, 255, 255, 0), #fff);
  pointer-events: none;
}
.chip-remove {
  border: 0;
  background: transparent;
  color: inherit;
  display: grid;
  place-items: center;
  padding: 0;
  margin-left: 1px;
  opacity: 0.65;
}
.chip-remove:hover {
  opacity: 1;
}
.inspector-attrs {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed var(--border);
}
.inspector-attrs-title {
  color: var(--text-2);
  font-size: 12px;
  font-weight: 650;
}
.inspector-attr {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  font-size: 12px;
}
.inspector-attr > span {
  width: 30px;
  flex-shrink: 0;
}
.inspector-attr .select {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding-top: 0;
  padding-bottom: 0;
  font-size: 12.5px;
}
.inspector-attr .input {
  flex: 1;
  min-width: 0;
  height: 30px;
  font-size: 12.5px;
}
.editor-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.spin {
  animation: spin 0.8s linear infinite;
}
/* 掌握度徽标：红 / 黄 / 绿，一眼扫出薄弱题 */
.mastery-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  border: 1px solid transparent;
}
.mastery-badge.is-clickable {
  cursor: pointer;
  transition: transform 0.12s, filter 0.12s;
}
.mastery-badge.is-clickable:hover {
  filter: brightness(0.95);
  transform: translateY(-0.5px);
}
.mastery-badge.mastery-0 {
  background: #fdeced;
  color: #c02b31;
  border-color: #f7d3d5;
}
.mastery-badge.mastery-1 {
  background: #fff6e6;
  color: #a9660a;
  border-color: #f8e3c2;
}
.mastery-badge.mastery-2 {
  background: #e9f7f0;
  color: #0f7d52;
  border-color: #cfeddd;
}
.judge-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.judge-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 14px 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #fff;
  cursor: pointer;
  text-align: center;
  transition: all 0.14s;
}
.judge-btn strong {
  font-size: 13px;
}
.judge-btn span {
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}
.judge-btn:hover:not(:disabled) {
  transform: translateY(-1px);
}
.judge-btn.ok {
  border-color: #bfe6d8;
  background: #f2fbf7;
}
.judge-btn.ok strong {
  color: #0f6e56;
}
.judge-btn.half {
  border-color: #f0dcb4;
  background: #fdf8ec;
}
.judge-btn.half strong {
  color: #8a5b12;
}
.judge-btn.bad {
  border-color: #f3c9c9;
  background: #fdf3f3;
}
.judge-btn.bad strong {
  color: #a12d2d;
}
.judge-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.err-chip {
  background: #f4f1fd;
  color: #6d4bb5;
  border: 1px solid #e6ddf9;
}
.inspector-attr-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}
.inspector-attr-label {
  font-size: 11.5px;
  color: var(--text-3);
  font-weight: 600;
}
.mastery-toggle {
  display: flex;
  gap: 4px;
}
.mastery-btn {
  flex: 1;
  border: 1px solid var(--border);
  background: #fff;
  color: var(--text-2);
  font-size: 11.5px;
  padding: 5px 0;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.14s;
}
.mastery-btn:hover {
  border-color: #c7ceee;
}
.mastery-btn.active {
  background: #eef0ff;
  border-color: #b9bdf0;
  color: #4f46e5;
  font-weight: 600;
}
.tag-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.tag-btn {
  border: 1px solid var(--border);
  background: #fff;
  color: var(--text-2);
  font-size: 11.5px;
  padding: 3px 9px;
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.14s;
}
.tag-btn:hover {
  border-color: #c7ceee;
}
.tag-btn.active {
  background: #f4f1fd;
  border-color: #d7c9f5;
  color: #6d4bb5;
  font-weight: 600;
}
</style>
