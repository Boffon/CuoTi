import { computed, ref, watch } from 'vue'
import { contextOfQuestion, state, ui } from '../store'
import { COMMON_SUBJECTS, DEFAULT_ERROR_TAGS, gradeRank } from '../types'
import { hasContentDoc } from '../utils/layout'
import { sortBankQuestions, type BankSortMode } from '../utils/questionOrder'

/**
 * 错题本筛选、排序与分页状态。
 * 从 BankView 抽出的纯列表逻辑：筛选项全部从题目来源快照派生，
 * 删掉试卷后选项依然完整；分页与筛选联动（条件变化回到第一页）。
 */
export function useBankFilters() {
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
        [...subjectOptions.value, ...state.students.flatMap((s) => s.subjects ?? []), ...COMMON_SUBJECTS]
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
  const knowledgeOptions = computed(() =>
    Array.from(new Set(state.questions.flatMap((q) => q.knowledge))).sort((a, b) => a.localeCompare(b, 'zh-CN'))
  )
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

  function resetFilters(): void {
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

  return {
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
  }
}
