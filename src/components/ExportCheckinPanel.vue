<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  FileDown,
  Loader2,
  Maximize2,
  MessageSquareText,
  RotateCcw,
  Save,
  Sparkles,
  Trash2
} from 'lucide-vue-next'
import AppModal from './AppModal.vue'
import {
  attemptsOfSession,
  deleteSession,
  paperOf,
  resultToMastery,
  state,
  submitExportCheckin,
  ui,
  updateSessionFeedback
} from '../store'
import { toast } from '../composables/toast'
import { copyText } from '../utils/clipboard'
import { generateCheckinAnalysis } from '../utils/report'
import { DEFAULT_ERROR_TAGS, MASTERY_META, type Mastery, type PracticeSession, type Question } from '../types'

interface DraftEntry {
  mastery: Mastery
  errorTags: string[]
}

const saving = ref(false)
const savingComment = ref(false)
const previewImage = ref('')
const pendingDelete = ref<PracticeSession | null>(null)
const selectedSessionId = ref<number | null>(null)

/** 教师评语草稿 */
const commentDraft = ref('')
/** AI 分析弹窗状态 */
const aiOpen = ref(false)
const aiBusy = ref(false)
const aiError = ref('')
const aiText = ref('')

/** 每道题当前的登记草稿（以 question.id 为键） */
const draftMap = reactive<Record<number, DraftEntry>>({})

/** 当前重做单是否已完成掌握情况录入 */
const isCheckedIn = computed(() => activeSession.value?.status === 'done')
const commentDirty = computed(() => {
  if (!activeSession.value) return false
  return commentDraft.value.trim() !== (activeSession.value.teacher_comment ?? '').trim()
})

const activeStudentName = computed(
  () => state.students.find((s) => s.id === ui.activeStudentId)?.name ?? '全部学员'
)

/** 当前学员（或全部）的导出重做单，按最新导出排最前 */
const records = computed(() =>
  state.sessions
    .filter(
      (s) =>
        s.mode === 'export' &&
        (ui.activeStudentId == null || s.student_id === ui.activeStudentId)
    )
    .sort((a, b) => b.started_at.localeCompare(a.started_at) || b.id - a.id)
)

const activeSession = computed<PracticeSession | null>(() => {
  if (!records.value.length) return null
  const found = records.value.find((s) => s.id === selectedSessionId.value)
  return found ?? records.value[0]
})

/** 按纸质卷导出顺序映射出的题目列表（已删除的题仍保留占位提示，不打乱题号） */
const sessionRows = computed(() => {
  const session = activeSession.value
  if (!session) return []
  return session.question_ids.map((id, index) => ({
    index: index + 1,
    id,
    question: state.questions.find((q) => q.id === id) ?? null
  }))
})

const validRows = computed(() =>
  sessionRows.value.filter((row): row is { index: number; id: number; question: Question } => !!row.question)
)

const errorTagOptions = computed(() =>
  Array.from(new Set([...DEFAULT_ERROR_TAGS, ...state.questions.flatMap((q) => q.error_tags ?? [])]))
)

function studentNameOf(session: PracticeSession): string {
  if (session.student_id == null) return '未指定学员'
  return state.students.find((s) => s.id === session.student_id)?.name ?? '未指定学员'
}

function formatTime(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 选中某份重做单时初始化登记草稿：已登记过则回填上次登记结果，否则沿用题目当前掌握度 */
function loadDraft(session: PracticeSession | null) {
  for (const key of Object.keys(draftMap)) delete draftMap[Number(key)]
  commentDraft.value = session?.teacher_comment ?? ''
  aiText.value = session?.ai_analysis ?? ''
  aiError.value = ''
  if (!session) return
  const attempts = attemptsOfSession(session.id)
  const attemptByQ = new Map(attempts.map((a) => [a.question_id, a]))
  for (const id of session.question_ids) {
    const q = state.questions.find((item) => item.id === id)
    if (!q) continue
    const prev = attemptByQ.get(id)
    draftMap[id] = {
      mastery: prev ? resultToMastery(prev.result) : q.mastery,
      errorTags: [...(q.error_tags ?? [])]
    }
  }
}

watch(
  () => [records.value.map((r) => r.id).join(','), ui.practiceSessionId],
  () => {
    if (ui.practiceSessionId && records.value.some((r) => r.id === ui.practiceSessionId)) {
      selectedSessionId.value = ui.practiceSessionId
      return
    }
    if (!records.value.some((r) => r.id === selectedSessionId.value)) {
      selectedSessionId.value = records.value[0]?.id ?? null
    }
  },
  { immediate: true }
)

watch(
  activeSession,
  (session) => {
    loadDraft(session)
  },
  { immediate: true }
)

const summary = computed(() => {
  let mastered = 0
  let half = 0
  let unmastered = 0
  for (const row of validRows.value) {
    const level = draftMap[row.id]?.mastery ?? row.question.mastery
    if (level === 2) mastered += 1
    else if (level === 1) half += 1
    else unmastered += 1
  }
  return { total: validRows.value.length, mastered, half, unmastered }
})

function setRowMastery(questionId: number, level: Mastery) {
  const entry = draftMap[questionId]
  if (entry) entry.mastery = level
}

function toggleRowTag(questionId: number, tag: string) {
  const entry = draftMap[questionId]
  if (!entry) return
  entry.errorTags = entry.errorTags.includes(tag)
    ? entry.errorTags.filter((item) => item !== tag)
    : [...entry.errorTags, tag]
}

function setAllMastery(level: Mastery) {
  for (const row of validRows.value) {
    if (draftMap[row.id]) draftMap[row.id].mastery = level
  }
  toast(`已将本卷 ${validRows.value.length} 题预填为「${MASTERY_META[level].label}」，可逐题微调后保存`, 'info', 2600)
}

async function saveCheckin() {
  const session = activeSession.value
  if (!session || !validRows.value.length) return
  saving.value = true
  try {
    const items = validRows.value.map((row) => ({
      questionId: row.id,
      mastery: draftMap[row.id]?.mastery ?? row.question.mastery,
      errorTags: draftMap[row.id]?.errorTags
    }))
    await submitExportCheckin(session.id, items, commentDraft.value)
    toast(
      `登记完成：已掌握 ${summary.value.mastered} 题 · 半懂 ${summary.value.half} 题 · 未掌握 ${summary.value.unmastered} 题，现在可以填写教师评语或使用 AI 分析`,
      'success',
      4200
    )
  } finally {
    saving.value = false
  }
}

async function saveComment(silent = false) {
  const session = activeSession.value
  if (!session || !isCheckedIn.value) return
  savingComment.value = true
  try {
    await updateSessionFeedback(session.id, { teacher_comment: commentDraft.value })
    if (!silent) toast('教师评语已保存', 'success', 2200)
  } finally {
    savingComment.value = false
  }
}

interface ReportLine {
  kind: 'h' | 'li' | 'p'
  text: string
}

const aiLines = computed<ReportLine[]>(() => {
  const lines: ReportLine[] = []
  for (const raw of aiText.value.split('\n')) {
    const text = raw.trim()
    if (!text) continue
    if (/^#{1,4}\s/.test(text)) {
      lines.push({ kind: 'h', text: text.replace(/^#{1,4}\s*/, '') })
    } else if (/^[-*•]\s+/.test(text)) {
      lines.push({ kind: 'li', text: text.replace(/^[-*•]\s+/, '') })
    } else if (/^\d+[.、)]\s*/.test(text)) {
      lines.push({ kind: 'li', text })
    } else {
      lines.push({ kind: 'p', text })
    }
  }
  return lines
})

/** 打开 AI 分析：若已有历史结果且未指定重算，直接展示；否则调用 AI 生成 */
async function openAiAnalysis(regenerate = false) {
  const session = activeSession.value
  if (!session || !isCheckedIn.value || aiBusy.value) return
  if (commentDirty.value) await saveComment(true)
  if (!regenerate && session.ai_analysis) {
    aiText.value = session.ai_analysis
    aiError.value = ''
    aiOpen.value = true
    return
  }
  if (!state.settings.ai.baseUrl.trim()) {
    toast('请先在「设置」里填写 AI 接口地址，再使用 AI 分析', 'warning', 4200)
    return
  }
  if (!validRows.value.length) {
    toast('当前重做单没有可分析的题目', 'warning')
    return
  }
  aiOpen.value = true
  aiBusy.value = true
  aiError.value = ''
  aiText.value = ''
  try {
    const result = await generateCheckinAnalysis(state.settings.ai, {
      studentName: studentNameOf(session),
      title: session.title,
      checkedInAt: formatTime(session.finished_at || session.started_at),
      teacherComment: commentDraft.value,
      items: validRows.value.map((row) => ({
        index: row.index,
        text: row.question.text || '',
        questionType: row.question.question_type || '其他',
        knowledge: row.question.knowledge ?? [],
        errorTags: draftMap[row.id]?.errorTags ?? row.question.error_tags ?? [],
        mastery: draftMap[row.id]?.mastery ?? row.question.mastery,
        wrongCount: row.question.wrong_count || 1
      }))
    })
    aiText.value = result
    await updateSessionFeedback(session.id, { ai_analysis: result })
  } catch (error) {
    aiError.value = (error as Error).message || 'AI 分析失败，请稍后重试'
    toast('AI 分析失败：' + aiError.value, 'error', 6000)
  } finally {
    aiBusy.value = false
  }
}

async function copyAiAnalysis() {
  if (!aiText.value) return
  const ok = await copyText(aiText.value)
  toast(
    ok ? 'AI 分析已复制，可直接粘贴到微信或 Word' : '复制失败，可手动选中文本按 Ctrl+C',
    ok ? 'success' : 'warning',
    3200
  )
}

/** 把本重做单中仍未掌握/半懂的题目重新带回导出区 */
function reExportPending(session: PracticeSession) {
  const ids = session.question_ids.filter((id) => {
    const q = state.questions.find((item) => item.id === id)
    return !!q && q.mastery !== 2
  })
  if (!ids.length) {
    toast('这份重做单里的题目已经全部掌握啦', 'success', 2600)
    return
  }
  ui.exportIds = ids
  ui.exportTab = 'export'
  toast(`已带入本单剩余的 ${ids.length} 道未掌握/半懂题目`, 'success', 2400)
}

/** 按原题单重新加载到导出区 */
function reExportAll(session: PracticeSession) {
  const ids = session.question_ids.filter((id) => state.questions.some((q) => q.id === id))
  if (!ids.length) {
    toast('原重做单的题目已全部被删除', 'warning')
    return
  }
  ui.exportIds = ids
  ui.exportTab = 'export'
  toast(`已重新载入 ${ids.length} 道题到导出区`, 'success', 2200)
}

async function confirmDelete() {
  if (!pendingDelete.value) return
  const target = pendingDelete.value
  pendingDelete.value = null
  await deleteSession(target.id)
  toast('已删除该重做单记录（不影响错题本中的题目与当前掌握度）', 'success', 3200)
}
</script>

<template>
  <div class="checkin-shell">
    <div v-if="!records.length" class="empty checkin-empty">
      <div class="empty-icon"><ClipboardCheck :size="24" /></div>
      <div class="empty-title">{{ activeStudentName }} 还没有导出重做单</div>
      <div class="empty-desc">
        在「导出错题卷」中成功导出 Word / PDF 后，系统会自动生成一份按题号对齐的重做单。学生做完后回到这里，按纸质卷题号十几秒就能登记完掌握情况。
      </div>
      <button class="btn btn-primary" @click="ui.exportTab = 'export'">
        <FileDown :size="14" /> 去导出错题卷
      </button>
    </div>

    <template v-else>
      <aside class="record-list">
        <div class="record-list-head">
          <span class="section-title" style="margin: 0">导出重做单（{{ records.length }}）</span>
          <span class="hint">{{ activeStudentName }}</span>
        </div>
        <div class="record-items">
          <button
            v-for="item in records"
            :key="item.id"
            class="record-card"
            :class="{ active: activeSession?.id === item.id }"
            @click="selectedSessionId = item.id"
          >
            <div class="record-top">
              <span class="record-title">{{ item.title }}</span>
              <span class="status-pill" :class="item.status === 'done' ? 'is-done' : 'is-pending'">
                {{ item.status === 'done' ? '已登记' : '待登记' }}
              </span>
            </div>
            <div class="record-meta">
              <span>{{ studentNameOf(item) }}</span>
              <span>·</span>
              <span>{{ item.question_ids.length }} 题</span>
              <template v-if="item.status === 'done' && item.right_count != null">
                <span>·</span>
                <span style="color: #0f7d52">已掌握 {{ item.right_count }}</span>
              </template>
            </div>
            <div class="record-time">
              <span>{{ formatTime(item.started_at) }}</span>
              <span v-if="item.ai_analysis" style="color: #4338ca">已AI分析</span>
              <span v-else-if="item.teacher_comment" style="color: #0f7d52">有评语</span>
              <span v-else-if="item.note">{{ item.note }}</span>
            </div>
          </button>
        </div>
      </aside>

      <section v-if="activeSession" class="checkin-main">
        <div class="checkin-head">
          <div style="min-width: 0">
            <div class="checkin-title-row">
              <h3>{{ activeSession.title }}</h3>
              <span class="status-pill" :class="activeSession.status === 'done' ? 'is-done' : 'is-pending'">
                {{ activeSession.status === 'done' ? '已登记（可修改）' : '待登记' }}
              </span>
            </div>
            <div class="hint" style="margin-top: 3px">
              {{ studentNameOf(activeSession) }} · 导出于 {{ formatTime(activeSession.started_at) }}
              <template v-if="activeSession.finished_at"> · 登记于 {{ formatTime(activeSession.finished_at) }}</template>
            </div>
          </div>

          <div class="checkin-head-actions">
            <button
              class="btn btn-sm"
              title="把这份重做单中目前仍未掌握或半懂的题目重新载入导出"
              @click="reExportPending(activeSession)"
            >
              <FileDown :size="13" /> 再导未掌握/半懂
            </button>
            <button class="btn btn-ghost btn-sm" title="按原题单重新导出" @click="reExportAll(activeSession)">
              <RotateCcw :size="13" /> 重导原卷
            </button>
            <button class="btn btn-ghost btn-icon" title="删除重做单" @click="pendingDelete = activeSession">
              <Trash2 :size="14" />
            </button>
          </div>
        </div>

        <div class="checkin-quickbar">
          <span class="hint">小技巧：先点「全部标为已掌握」，再只把孩子没做对的那几题改成「未掌握」或「半懂」</span>
          <div class="quickbar-btns">
            <button class="btn btn-sm" @click="setAllMastery(2)">
              <CheckCircle2 :size="13" /> 全部标为已掌握
            </button>
            <button class="btn btn-ghost btn-sm" @click="setAllMastery(0)">全部标为未掌握</button>
          </div>
        </div>

        <div class="checkin-rows">
          <div v-for="row in sessionRows" :key="row.index" class="checkin-row" :class="{ missing: !row.question }">
            <div class="row-top">
              <div class="row-no">{{ row.index }}</div>

              <template v-if="row.question">
                <button
                  v-if="row.question.image"
                  type="button"
                  class="row-thumb"
                  title="点击查看大图"
                  @click="previewImage = row.question.image"
                >
                  <img :src="row.question.image" loading="lazy" />
                  <span class="thumb-zoom"><Maximize2 :size="11" /></span>
                </button>
                <div class="row-info">
                  <div class="row-text">{{ row.question.text || '（图片题 · 点击左侧缩略图可放大）' }}</div>
                  <div class="row-meta">
                    <span class="badge badge-gray">{{ row.question.question_type }}</span>
                    <span>已错 {{ row.question.wrong_count }} 次</span>
                    <span v-if="row.question.knowledge.length">· {{ row.question.knowledge.slice(0, 2).join(' / ') }}</span>
                    <span v-if="paperOf(row.question)?.title">· {{ paperOf(row.question)?.title }}</span>
                  </div>
                </div>

                <div class="mastery-seg">
                  <button
                    type="button"
                    class="seg-btn m0"
                    :class="{ active: draftMap[row.id]?.mastery === 0 }"
                    @click="setRowMastery(row.id, 0)"
                  >
                    未掌握
                  </button>
                  <button
                    type="button"
                    class="seg-btn m1"
                    :class="{ active: draftMap[row.id]?.mastery === 1 }"
                    @click="setRowMastery(row.id, 1)"
                  >
                    半懂
                  </button>
                  <button
                    type="button"
                    class="seg-btn m2"
                    :class="{ active: draftMap[row.id]?.mastery === 2 }"
                    @click="setRowMastery(row.id, 2)"
                  >
                    已掌握
                  </button>
                </div>
              </template>

              <div v-else class="hint">该题目已从错题本中删除（原 ID #{{ row.id }}）</div>
            </div>

            <div
              v-if="row.question && draftMap[row.id] && draftMap[row.id].mastery !== 2"
              class="row-tags"
            >
              <span class="row-tags-label">补充错因：</span>
              <button
                v-for="tag in errorTagOptions.slice(0, 10)"
                :key="tag"
                type="button"
                class="mini-tag"
                :class="{ active: draftMap[row.id].errorTags.includes(tag) }"
                @click="toggleRowTag(row.id, tag)"
              >
                {{ tag }}
              </button>
            </div>
          </div>
          <div class="comment-card" :class="{ locked: !isCheckedIn }">
            <div class="comment-head">
              <div class="comment-title">
                <MessageSquareText :size="14" />
                <span>教师评语</span>
                <span v-if="!isCheckedIn" class="hint" style="font-weight: 400">（请先保存本次掌握情况录入后再填写）</span>
              </div>
              <button
                v-if="isCheckedIn && commentDirty"
                type="button"
                class="btn btn-sm"
                :disabled="savingComment"
                @click="saveComment(false)"
              >
                <Loader2 v-if="savingComment" :size="12" class="spin" />
                <Save v-else :size="12" /> 保存评语
              </button>
            </div>
            <textarea
              v-model="commentDraft"
              class="comment-input"
              rows="3"
              :disabled="!isCheckedIn"
              :placeholder="
                isCheckedIn
                  ? '输入对孩子本次做题的评语、课堂表现或下节课提醒（AI 分析会结合评语一起生成建议）…'
                  : '完成上方掌握情况录入并点击右下角「保存登记结果」后，即可输入教师评语并启用 AI 分析'
              "
              @blur="commentDirty && saveComment(true)"
            />
          </div>
        </div>

        <div class="checkin-footer">
          <div class="footer-stats">
            <span>共 <strong>{{ summary.total }}</strong> 题</span>
            <span class="stat-pill m2">已掌握 {{ summary.mastered }}</span>
            <span class="stat-pill m1">半懂 {{ summary.half }}</span>
            <span class="stat-pill m0">未掌握 {{ summary.unmastered }}</span>
          </div>
          <div class="footer-actions">
            <button
              type="button"
              class="btn ai-btn"
              :class="{ 'is-disabled': !isCheckedIn }"
              :disabled="!isCheckedIn || aiBusy"
              :title="isCheckedIn ? '结合本次掌握情况与教师评语生成 AI 分析' : '请先点击「保存登记结果」录入掌握情况'"
              @click="openAiAnalysis(false)"
            >
              <Loader2 v-if="aiBusy" :size="14" class="spin" />
              <Sparkles v-else :size="14" />
              {{ aiBusy ? 'AI 分析中…' : activeSession.ai_analysis ? 'AI 分析（查看）' : 'AI 分析' }}
            </button>
            <button class="btn btn-primary" :disabled="saving || !validRows.length" @click="saveCheckin">
              <Loader2 v-if="saving" :size="14" class="spin" />
              <Check v-else :size="14" />
              {{ activeSession.status === 'done' ? '更新登记结果' : '保存登记结果' }}
            </button>
          </div>
        </div>
      </section>
    </template>

    <AppModal v-if="aiOpen" title="本次重做单 · AI 学情分析" :width="760" @close="aiOpen = false">
      <template #description>
        {{ activeSession ? `${studentNameOf(activeSession)} · ${activeSession.title}` : '' }} · 结合本次掌握情况与教师评语生成，可直接复制发给家长。
      </template>

      <div v-if="aiBusy" class="ai-loading">
        <Loader2 :size="18" class="spin" />
        <div>
          <div style="font-weight: 600; font-size: 13.5px">正在结合掌握情况与教师评语分析…</div>
          <div class="hint" style="margin-top: 2px">通常需要 5~30 秒，本地模型首次加载可能稍慢。</div>
        </div>
      </div>

      <div v-else-if="aiError" class="ai-error">
        <div style="font-weight: 600; color: #b91c1c">分析失败</div>
        <div style="margin: 6px 0; font-size: 13px; color: #7f1d1d">{{ aiError }}</div>
        <div class="hint">请检查「设置」里的 AI 接口地址、模型名是否可用，或稍后点击「重试」。</div>
      </div>

      <article v-else class="ai-report-body">
        <template v-for="(line, index) in aiLines" :key="index">
          <h4 v-if="line.kind === 'h'" class="ai-h">{{ line.text }}</h4>
          <div v-else-if="line.kind === 'li'" class="ai-li"><i class="ai-dot" />{{ line.text }}</div>
          <p v-else class="ai-p">{{ line.text }}</p>
        </template>
      </article>

      <template #actions>
        <button class="btn" @click="aiOpen = false">关闭</button>
        <button class="btn" :disabled="aiBusy" @click="openAiAnalysis(true)">
          <RotateCcw v-if="aiError" :size="13" />
          <Sparkles v-else :size="13" />
          {{ aiError ? '重试' : '重新生成' }}
        </button>
        <button v-if="aiText && !aiBusy" class="btn btn-primary" @click="copyAiAnalysis">
          <Copy :size="13" /> 复制全文
        </button>
      </template>
    </AppModal>

    <AppModal v-if="previewImage" title="题目图片预览" :width="720" @close="previewImage = ''">
      <img :src="previewImage" style="width: 100%; border-radius: 8px; border: 1px solid var(--border)" />
    </AppModal>

    <AppModal v-if="pendingDelete" title="删除这份重做单？" @close="pendingDelete = null">
      <template #description>
        只删除这份导出与登记记录，错题本里的题目及当前掌握状态都会完整保留。
      </template>
      <div class="hint">重做单：「{{ pendingDelete.title }}」（共 {{ pendingDelete.question_ids.length }} 题）</div>
      <template #actions>
        <button class="btn" @click="pendingDelete = null">取消</button>
        <button class="btn btn-danger" @click="confirmDelete"><Trash2 :size="13" /> 确认删除</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.checkin-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.checkin-empty {
  flex: 1;
}
.record-list {
  width: 290px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: #fbfcff;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.record-list-head {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: #fff;
}
.record-items {
  flex: 1;
  overflow: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.record-card {
  width: 100%;
  text-align: left;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: pointer;
  transition: all 0.14s;
}
.record-card:hover {
  border-color: #c7d0ee;
}
.record-card.active {
  border-color: var(--accent);
  background: #f5f7ff;
  box-shadow: 0 0 0 2px rgba(79, 70, 229, 0.08);
}
.record-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.record-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  line-height: 1.4;
  word-break: break-word;
}
.record-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-2);
}
.record-time {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 5px;
  font-size: 11px;
  color: var(--text-3);
}
.status-pill {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.status-pill.is-pending {
  background: #fff4ed;
  color: #c2410c;
  border-color: #fed7aa;
}
.status-pill.is-done {
  background: #e9f7f0;
  color: #0f7d52;
  border-color: #c6ebd7;
}
.checkin-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
}
.checkin-head {
  padding: 12px 18px;
  background: #fff;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.checkin-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.checkin-title-row h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}
.checkin-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.checkin-quickbar {
  padding: 9px 18px;
  background: #f8f9fe;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.quickbar-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
.checkin-rows {
  flex: 1;
  overflow: auto;
  padding: 14px 18px 24px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.checkin-row {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 14px;
}
.checkin-row.missing {
  opacity: 0.65;
  background: #fafbfd;
}
.row-top {
  display: flex;
  align-items: center;
  gap: 12px;
}
.row-no {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #eef1ff;
  color: #4338ca;
  font-size: 13px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.row-thumb {
  position: relative;
  width: 66px;
  height: 50px;
  padding: 0;
  border-radius: 6px;
  border: 1px solid var(--border);
  overflow: hidden;
  background: #fff;
  cursor: pointer;
  flex-shrink: 0;
}
.row-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top;
  display: block;
}
.thumb-zoom {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.58);
  color: #fff;
  display: grid;
  place-items: center;
  opacity: 0;
  transition: opacity 0.14s;
}
.row-thumb:hover .thumb-zoom {
  opacity: 1;
}
.row-info {
  flex: 1;
  min-width: 0;
}
.row-text {
  font-size: 13px;
  color: var(--text);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.row-meta {
  margin-top: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-3);
}
.mastery-seg {
  display: inline-flex;
  gap: 5px;
  flex-shrink: 0;
}
.seg-btn {
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: #fff;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.14s;
}
.seg-btn:hover {
  border-color: #c2c9dc;
}
.seg-btn.m0.active {
  background: #fdeced;
  border-color: #ef9a9f;
  color: #c02b31;
}
.seg-btn.m1.active {
  background: #fff6e6;
  border-color: #f3c984;
  color: #a9660a;
}
.seg-btn.m2.active {
  background: #e9f7f0;
  border-color: #8fd3b1;
  color: #0f7d52;
}
.row-tags {
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px dashed #edf0f7;
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.row-tags-label {
  font-size: 11px;
  color: var(--text-3);
  margin-right: 2px;
}
.mini-tag {
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: #fff;
  font-size: 11px;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.12s;
}
.mini-tag:hover {
  border-color: #c2c9dc;
}
.mini-tag.active {
  background: #fff1f2;
  border-color: #fda4af;
  color: #be123c;
  font-weight: 600;
}
.checkin-footer {
  padding: 12px 18px;
  background: #fff;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.footer-stats {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-2);
}
.stat-pill {
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
}
.stat-pill.m2 {
  background: #e9f7f0;
  color: #0f7d52;
}
.stat-pill.m1 {
  background: #fff6e6;
  color: #a9660a;
}
.stat-pill.m0 {
  background: #fdeced;
  color: #c02b31;
}
.footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ai-btn {
  background: #eef1ff;
  border-color: #c7d2fe;
  color: #4338ca;
  font-weight: 600;
}
.ai-btn:hover:not(:disabled) {
  background: #e0e7ff;
  border-color: #a5b4fc;
}
.ai-btn.is-disabled,
.ai-btn:disabled {
  background: #f1f5f9;
  border-color: #e2e8f0;
  color: #94a3b8;
  cursor: not-allowed;
  opacity: 1;
}
.comment-card {
  margin-top: 6px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px 14px;
}
.comment-card.locked {
  background: #f8fafc;
  border-style: dashed;
}
.comment-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.comment-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 650;
  color: var(--text);
}
.comment-input {
  width: 100%;
  resize: vertical;
  min-height: 70px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text);
  background: #fff;
  box-sizing: border-box;
}
.comment-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.1);
}
.comment-input:disabled {
  background: #f1f5f9;
  color: #94a3b8;
  cursor: not-allowed;
}
.ai-loading {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 10px;
}
.ai-error {
  padding: 12px 14px;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
}
.ai-report-body {
  max-height: 60vh;
  overflow: auto;
  padding: 4px 2px;
  line-height: 1.75;
  font-size: 13.5px;
  color: var(--text);
}
.ai-h {
  margin: 14px 0 6px;
  font-size: 14px;
  font-weight: 700;
  color: #312e81;
}
.ai-h:first-child {
  margin-top: 0;
}
.ai-p {
  margin: 4px 0 8px;
}
.ai-li {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 4px 0;
}
.ai-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
  margin-top: 9px;
  flex-shrink: 0;
}
.spin {
  animation: spin 0.8s linear infinite;
}
</style>
