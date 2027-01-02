import { computed, ref, type Ref } from 'vue'
import { contextOfQuestion, setQuestionMastery, setQuestionsMastery, state, ui, updateQuestion } from '../store'
import { toast } from './toast'
import { MASTERY_META, type Mastery, type Question } from '../types'

/**
 * 题库页的批量与单题属性操作：掌握度、错因标签、科目、年级、导出待攻克。
 * 从 BankView.vue 拆出，视图只保留排版与交互编排。
 */
export function useBankBulk(draft: Ref<Question | null>, filterStudent: Ref<string>) {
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

  return {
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
  }
}
