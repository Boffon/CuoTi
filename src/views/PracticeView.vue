<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { CheckCircle2, ChevronRight, Clock, Eye, EyeOff, Flag, ListChecks, Loader2, Play, RotateCcw, Target, XCircle } from 'lucide-vue-next'
import { abandonSession, contextOfQuestion, finishSession, nextLessonDate, recordAttempt, startSession, state, ui } from '../store'
import { toast } from '../composables/toast'
import { DEFAULT_ERROR_TAGS, MASTERY_META, type AttemptResult, type PracticeSession, type Question } from '../types'
import { buildPlan, dueQuestions, formatDuration } from '../utils/practice'
import { invertIdSelection, selectAllIds, toggleIdSelection } from '../utils/selection'

const phase = ref<'setup' | 'run' | 'done'>('setup')
const busy = ref(false)
const session = ref<PracticeSession | null>(null)
const queue = ref<Question[]>([])
const cursor = ref(0)
const showAnswer = ref(false)
const resultMap = ref<Record<number, AttemptResult>>({})
const spent = ref(0)
const startedAt = ref(0)
let ticker = 0

const filters = reactive({
  subject: '',
  knowledge: '',
  errorTag: '',
  mastery: '',
  count: 10
})

const students = computed(() => state.students.filter((s) => !s.archived))
const activeStudentName = computed(() => state.students.find((s) => s.id === ui.activeStudentId)?.name ?? '全部学员')

/** 当前学员的错题池 */
const pool = computed(() => {
  const base = ui.activeStudentId == null ? state.questions : state.questions.filter((q) => q.student_id === ui.activeStudentId)
  return base.filter((q) => {
    const ctx = contextOfQuestion(q)
    if (filters.subject && ctx.subject !== filters.subject) return false
    if (filters.knowledge && !q.knowledge.includes(filters.knowledge)) return false
    if (filters.errorTag && !q.error_tags.includes(filters.errorTag)) return false
    if (filters.mastery !== '' && String(q.mastery) !== filters.mastery) return false
    return true
  })
})

/** 到期 = 下次上课日之前要复查的题 */
const lessonDeadline = computed(() => nextLessonDate(ui.activeStudentId))
const dueList = computed(() => dueQuestions(pool.value, lessonDeadline.value))
/** 勾选复习使用独立清单；筛选用外已选项仍保留，但会明确提示数量 */
const selectedReviewQuestions = computed(() =>
  ui.reviewIds.map((id) => state.questions.find((question) => question.id === id)).filter((question): question is Question => !!question)
)
const hiddenReviewSelectionCount = computed(() => {
  const visible = new Set(pool.value.map((question) => question.id))
  return selectedReviewQuestions.value.filter((question) => !visible.has(question.id)).length
})
const allReviewCandidatesSelected = computed(
  () => pool.value.length > 0 && pool.value.every((question) => ui.reviewIds.includes(question.id))
)
const subjectOptions = computed(() =>
  Array.from(new Set(state.questions.map((q) => contextOfQuestion(q).subject).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh-CN'))
)
const knowledgeOptions = computed(() =>
  Array.from(new Set(pool.value.flatMap((q) => q.knowledge))).sort((a, b) => a.localeCompare(b, 'zh-CN'))
)
const errorTagOptions = computed(() => Array.from(new Set([...DEFAULT_ERROR_TAGS, ...state.questions.flatMap((q) => q.error_tags)])))

const current = computed(() => queue.value[cursor.value])
const total = computed(() => queue.value.length)
const answered = computed(() => Object.keys(resultMap.value).length)
const correctCount = computed(() => Object.values(resultMap.value).filter((r) => r === 'right').length)
const partialCount = computed(() => Object.values(resultMap.value).filter((r) => r === 'partial').length)
const wrongCount = computed(() => Object.values(resultMap.value).filter((r) => r === 'wrong').length)
const accuracy = computed(() => (answered.value ? Math.round((correctCount.value / answered.value) * 100) : 0))
const progress = computed(() => (total.value ? Math.round((cursor.value / total.value) * 100) : 0))

const todayReview = computed(() => {
  const list = dueQuestions(pool.value, lessonDeadline.value)
  return { count: list.length, minutes: Math.max(3, Math.round(list.length * 1.5)) }
})

const recentSessions = computed(() => state.sessions.filter((s) => s.status === 'done').slice(0, 5))

/** 切换学员时清掉不属于该学员的复习勾选，避免跨学员误练 */
watch(
  () => ui.activeStudentId,
  (studentId) => {
    if (studentId == null) return
    ui.reviewIds = ui.reviewIds.filter(
      (id) => state.questions.find((question) => question.id === id)?.student_id === studentId
    )
  }
)

function startTimer() {
  startedAt.value = Date.now()
  window.clearInterval(ticker)
  ticker = window.setInterval(() => {
    spent.value = Math.round((Date.now() - startedAt.value) / 1000)
  }, 1000)
}

function stopTimer() {
  window.clearInterval(ticker)
  ticker = 0
}

async function begin(list: Question[], mode: PracticeSession['mode'], title: string) {
  if (!list.length) {
    toast('没有可练习的题目，请调整筛选条件或先录入错题', 'warning')
    return
  }
  busy.value = true
  try {
    const created = await startSession({
      mode,
      questionIds: list.map((q) => q.id),
      title,
      studentId: ui.activeStudentId
    })
    session.value = created
    queue.value = list
    cursor.value = 0
    resultMap.value = {}
    showAnswer.value = false
    spent.value = 0
    phase.value = 'run'
    startTimer()
  } finally {
    busy.value = false
  }
}

async function startDue() {
  const list = dueQuestions(pool.value, lessonDeadline.value)
  await begin(list, 'review', `${activeStudentName.value} · 下次课复查 ${list.length} 题`)
}

/** 只复习勾选题：空选择不回退成全部，未勾选题不会产生作答或排程更新 */
async function startSelectedReview() {
  const list = [...selectedReviewQuestions.value]
  if (!list.length) {
    toast('请先勾选需要复习的题目', 'warning')
    return
  }
  await begin(list, 'review', `勾选复习 ${list.length} 题`)
}

function toggleReviewSelection(id: number): void {
  ui.reviewIds = toggleIdSelection(ui.reviewIds, id)
}

function selectAllReviewCandidates(): void {
  ui.reviewIds = selectAllIds(ui.reviewIds, pool.value.map((question) => question.id))
}

function invertReviewCandidates(): void {
  ui.reviewIds = invertIdSelection(ui.reviewIds, pool.value.map((question) => question.id))
}

function clearReviewSelection(): void {
  ui.reviewIds = []
}

async function startCustom() {
  if (ui.exportIds.length >= 2) {
    const picked = state.questions.filter((q) => ui.exportIds.includes(q.id))
    await begin(picked, 'custom', `${activeStudentName.value} · 自选 ${picked.length} 题`)
    return
  }
  const list = buildPlan(pool.value, { count: filters.count })
  await begin(list, 'custom', `${activeStudentName.value} · 组卷 ${list.length} 题`)
}

async function startWrong() {
  const list = buildPlan(
    pool.value.filter((q) => q.mastery !== 2),
    { count: filters.count }
  )
  await begin(list, 'wrong', `${activeStudentName.value} · 错题重做 ${list.length} 题`)
}

/** 手动作答判定：记录一次 attempt 并推进 */
async function judge(result: AttemptResult) {
  const question = current.value
  const active = session.value
  if (!question || !active) return
  const duration = startedAt.value ? Date.now() - startedAt.value : 0
  await recordAttempt({ sessionId: active.id, question, result, durationMs: duration })
  resultMap.value = { ...resultMap.value, [question.id]: result }
  showAnswer.value = false
  if (cursor.value + 1 >= total.value) {
    await complete()
    return
  }
  cursor.value += 1
  startedAt.value = Date.now()
}

async function complete() {
  const active = session.value
  stopTimer()
  if (active) {
    await finishSession(active.id)
    session.value = state.sessions.find((s) => s.id === active.id) ?? active
  }
  phase.value = 'done'
}

async function stopAndExit() {
  // 结果页再点「回到组卷」时不能再走 complete()：会话已结束，
  // 重复 complete 只会把 phase 又设成 done，看起来就是按钮没反应。
  if (phase.value === 'done') {
    backToSetup()
    return
  }
  if (session.value && answered.value > 0) {
    await complete()
    return
  }
  if (session.value) await abandonSession(session.value.id)
  stopTimer()
  phase.value = 'setup'
}

async function restartSame() {
  if (!session.value) return
  const ids = session.value.question_ids
  const list = ids.map((id) => state.questions.find((q) => q.id === id)).filter((q): q is Question => !!q)
  await begin(list, session.value.mode, `${session.value.title}（重做）`)
}

function backToSetup() {
  stopTimer()
  phase.value = 'setup'
  session.value = null
  queue.value = []
  resultMap.value = {}
  cursor.value = 0
  showAnswer.value = false
  spent.value = 0
}

onMounted(() => {
  if (ui.exportIds.length >= 2) filters.count = Math.min(30, ui.exportIds.length)
})

onBeforeUnmount(() => stopTimer())
</script>

<template>
  <div class="view">
    <div class="workspace practice-page">
      <!-- 组卷 -->
      <template v-if="phase === 'setup'">
        <div class="page-head">
          <div>
            <p>按学员、知识点、错因挑题，逐题看上图作答、手动判对错。判定结果会自动更新掌握度与下次复习时间。</p>
          </div>
          <div class="hint">当前学员：<strong style="color: var(--text)">{{ activeStudentName }}</strong></div>
        </div>

        <div class="review-banner card card-pad">
          <div class="banner-left">
            <div class="banner-icon"><Clock :size="18" /></div>
            <div>
              <div class="banner-title">下次课（{{ lessonDeadline.slice(5) }}）要复查 {{ todayReview.count }} 题</div>
              <div class="hint">
                按课次排程：答错排到下次课重来，答对逐次拉长到第 1 / 2 / 4 / 8 次课后再复查，走完即结案。预计
                {{ todayReview.minutes }} 分钟。
              </div>
            </div>
          </div>
          <button class="btn btn-primary" :disabled="!todayReview.count || busy" @click="startDue">
            <Play :size="14" /> 复习全部到期
          </button>
        </div>

        <div class="card card-pad review-picker">
          <div class="review-picker-head">
            <div>
              <div class="section-title"><ListChecks :size="15" /> 勾选复习</div>
              <div class="hint">
                只练勾选题，未勾选题目不会改变掌握度或复查日期；与上方「复习全部到期」互不影响。
              </div>
            </div>
            <span class="badge badge-indigo">已选 {{ selectedReviewQuestions.length }} 题</span>
          </div>
          <div class="review-picker-actions">
            <button class="btn btn-sm" :disabled="!pool.length" @click="selectAllReviewCandidates">
              {{ allReviewCandidatesSelected ? '已全选当前结果' : '全选当前结果' }}
            </button>
            <button class="btn btn-sm" :disabled="!pool.length" @click="invertReviewCandidates">反选当前结果</button>
            <button class="btn btn-ghost btn-sm" :disabled="!selectedReviewQuestions.length" @click="clearReviewSelection">取消全选</button>
            <span v-if="hiddenReviewSelectionCount" class="hint">另有 {{ hiddenReviewSelectionCount }} 道已选题不在当前筛选结果中，仍会计入本次复习。</span>
          </div>
          <div v-if="pool.length" class="review-option-list">
            <label
              v-for="question in pool"
              :key="question.id"
              class="review-option"
              :class="{ selected: ui.reviewIds.includes(question.id) }"
            >
              <input type="checkbox" :checked="ui.reviewIds.includes(question.id)" @change="toggleReviewSelection(question.id)" />
              <span class="review-option-text">{{ question.text || '（图片题）' }}</span>
              <span class="badge badge-gray">{{ question.question_type }}</span>
              <span v-if="question.review && question.review.next_at <= lessonDeadline" class="review-due">到期</span>
              <span v-else class="hint">未到期</span>
            </label>
          </div>
          <div v-else class="hint review-picker-empty">当前筛选条件下没有题目，可调整下方组卷条件。</div>
          <div class="review-picker-foot">
            <span class="hint">可从「错题本」勾选后点「复习所选」带到这里；1 道题也可以开始。</span>
            <button class="btn btn-primary" :disabled="!selectedReviewQuestions.length || busy" @click="startSelectedReview">
              <Loader2 v-if="busy" :size="14" class="spin" />
              <Play v-else :size="14" /> 只复习勾选 {{ selectedReviewQuestions.length }} 题
            </button>
          </div>
        </div>

        <div class="practice-grid">
          <div class="card card-pad">
            <div class="section-title">组卷条件</div>
            <div class="row-2">
              <div class="field">
                <label class="label">学科</label>
                <select v-model="filters.subject" class="select">
                  <option value="">全部学科</option>
                  <option v-for="s in subjectOptions" :key="s">{{ s }}</option>
                </select>
              </div>
              <div class="field">
                <label class="label">知识点</label>
                <select v-model="filters.knowledge" class="select">
                  <option value="">全部知识点</option>
                  <option v-for="k in knowledgeOptions" :key="k">{{ k }}</option>
                </select>
              </div>
            </div>
            <div class="row-2">
              <div class="field">
                <label class="label">错因</label>
                <select v-model="filters.errorTag" class="select">
                  <option value="">全部错因</option>
                  <option v-for="t in errorTagOptions" :key="t">{{ t }}</option>
                </select>
              </div>
              <div class="field">
                <label class="label">掌握度</label>
                <select v-model="filters.mastery" class="select">
                  <option value="">全部</option>
                  <option value="0">未掌握</option>
                  <option value="1">半懂</option>
                  <option value="2">已掌握</option>
                </select>
              </div>
            </div>
            <div class="field">
              <label class="label">题量 · {{ filters.count }} 题</label>
              <input v-model.number="filters.count" type="range" min="3" max="30" step="1" class="range" />
            </div>

            <div class="pool-hint">
              候选池 <strong>{{ pool.length }}</strong> 题 · 到期 <strong>{{ dueList.length }}</strong> 题
              <span v-if="ui.exportIds.length" class="badge badge-indigo" style="margin-left: 6px">题库已勾选 {{ ui.exportIds.length }} 题</span>
            </div>

            <div class="btn-row">
              <button class="btn btn-primary" :disabled="busy" @click="startCustom">
                <Loader2 v-if="busy" :size="14" class="spin" />
                <Target v-else :size="14" />
                开始组卷
              </button>
              <button class="btn" :disabled="busy || !pool.length" @click="startWrong"><RotateCcw :size="14" /> 错题重做</button>
            </div>
            <div class="hint" style="margin-top: 8px">
              在「题库」勾选 2 题以上时，上面按钮会直接练勾选的题；组卷会优先挑重点标记和做错次数多的题，并限制同一知识点最多 3 题。
            </div>
          </div>

          <div class="card card-pad">
            <div class="section-title">最近练习</div>
            <div v-if="!recentSessions.length" class="hint" style="padding: 20px 0; text-align: center">
              还没有练习记录。完成一次练习后，这里会显示正确率与用时。
            </div>
            <div v-else class="session-list">
              <div v-for="item in recentSessions" :key="item.id" class="session-row">
                <div style="flex: 1; min-width: 0">
                  <div class="session-title">{{ item.title }}</div>
                  <div class="hint" style="font-size: 11.5px">
                    {{ item.question_ids.length }} 题 · 对 {{ item.right_count ?? 0 }} ·
                    {{ item.finished_at ? new Date(item.finished_at).toLocaleDateString('zh-CN') : '' }}
                  </div>
                </div>
                <span class="badge badge-gray">{{ item.mode === 'review' ? '复习' : item.mode === 'wrong' ? '重做' : '组卷' }}</span>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- 作答 -->
      <template v-else-if="phase === 'run' && current">
        <div class="run-head">
          <div style="display: flex; align-items: center; gap: 10px">
            <span class="badge badge-indigo">第 {{ cursor + 1 }} / {{ total }} 题</span>
            <span class="hint">{{ session?.title }}</span>
          </div>
          <div style="display: flex; align-items: center; gap: 8px">
            <span class="hint"><Clock :size="12" /> {{ formatDuration(spent * 1000) }}</span>
            <button class="btn btn-ghost btn-sm" @click="stopAndExit"><Flag :size="12" /> 结束练习</button>
          </div>
        </div>
        <div class="progress-track"><div class="progress-fill" :style="{ width: `${progress}%` }" /></div>

        <div class="run-body">
          <div class="question-pane card">
            <div class="question-meta">
              <span class="badge" :class="`mastery-badge ${MASTERY_META[current.mastery].className}`">{{ MASTERY_META[current.mastery].label }}</span>
              <span class="chip" style="height: 20px; font-size: 11px">{{ current.question_type }}</span>
              <span v-if="current.knowledge.length" class="chip" style="height: 20px; font-size: 11px">{{ current.knowledge[0] }}</span>
              <span class="hint" style="margin-left: auto">{{ contextOfQuestion(current).student_name }} · {{ contextOfQuestion(current).paper_title || '独立错题' }}</span>
            </div>
            <div class="question-image">
              <img v-if="current.image" :src="current.image" alt="题目" />
              <div v-else class="hint" style="padding: 40px; text-align: center">这道题没有题目图片</div>
            </div>
            <div v-if="current.text" class="question-text">{{ current.text }}</div>

            <div v-if="showAnswer" class="answer-block">
              <div class="answer-title">参考答案</div>
              <img v-if="current.answerImage" :src="current.answerImage" alt="答案" class="answer-image" />
              <div v-if="current.answer" class="answer-text">{{ current.answer }}</div>
              <div v-if="!current.answerImage && !current.answer" class="hint">这道题还没有录入答案，可在题库的题目文档里补充。</div>
            </div>
          </div>

          <div class="judge-pane">
            <button class="btn judge-toggle" @click="showAnswer = !showAnswer">
              <EyeOff v-if="showAnswer" :size="14" />
              <Eye v-else :size="14" />
              {{ showAnswer ? '收起答案' : '看答案' }}
            </button>
            <div class="judge-title">这道题做对了吗？</div>
            <button class="judge-btn right" @click="judge('right')">
              <CheckCircle2 :size="16" /> 做对了
              <span class="judge-tip">掌握度 +1，复习间隔拉长</span>
            </button>
            <button class="judge-btn partial" @click="judge('partial')">
              <ChevronRight :size="16" /> 半懂
              <span class="judge-tip">思路对但没做全，明天再来</span>
            </button>
            <button class="judge-btn wrong" @click="judge('wrong')">
              <XCircle :size="16" /> 做错了
              <span class="judge-tip">回到未掌握，累计错次 +1</span>
            </button>
            <div class="judge-stats">
              已判 {{ answered }} 题 · 对 {{ correctCount }} · 半 {{ partialCount }} · 错 {{ wrongCount }}
            </div>
          </div>
        </div>
      </template>

      <!-- 结果 -->
      <template v-else-if="phase === 'done'">
        <div class="page-head">
          <div>
            <h1>练习完成</h1>
            <p>{{ session?.title }}</p>
          </div>
          <button class="btn" @click="backToSetup">返回组卷</button>
        </div>

        <div class="result-grid">
          <div class="result-card">
            <div class="result-num">{{ accuracy }}%</div>
            <div class="result-cap">正确率</div>
          </div>
          <div class="result-card">
            <div class="result-num ok">{{ correctCount }}</div>
            <div class="result-cap">做对</div>
          </div>
          <div class="result-card">
            <div class="result-num warn">{{ partialCount }}</div>
            <div class="result-cap">半懂</div>
          </div>
          <div class="result-card">
            <div class="result-num bad">{{ wrongCount }}</div>
            <div class="result-cap">做错</div>
          </div>
        </div>

        <div class="card card-pad" style="margin-top: 16px">
          <div class="section-title">逐题结果</div>
          <div class="result-list">
            <div v-for="question in queue" :key="question.id" class="result-row">
              <span class="result-dot" :class="resultMap[question.id] || 'none'" />
              <span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                {{ question.text ? question.text.slice(0, 42) : '（图片题）' }}
              </span>
              <span class="hint">{{ contextOfQuestion(question).subject }}</span>
              <span class="badge" :class="resultMap[question.id] === 'right' ? 'badge-teal' : resultMap[question.id] === 'partial' ? 'badge-amber' : 'badge-rose'">
                {{ resultMap[question.id] === 'right' ? '对' : resultMap[question.id] === 'partial' ? '半' : '错' }}
              </span>
            </div>
          </div>
        </div>

        <div class="btn-row" style="margin-top: 16px">
          <button class="btn btn-primary" @click="restartSame"><RotateCcw :size="14" /> 再做一遍</button>
          <button class="btn" @click="backToSetup">回到组卷</button>
          <button class="btn" @click="ui.view = 'stats'">查看统计</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.practice-page {
  overflow: auto;
}
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}
.page-head p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.7;
  max-width: 640px;
}
.review-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
  background: linear-gradient(120deg, #fbfbff, #f4f6ff);
  border-color: #e2e6f7;
}
.banner-left {
  display: flex;
  align-items: center;
  gap: 12px;
}
.banner-icon {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: #fff;
  border: 1px solid #e2e6f7;
  color: #4f46e5;
  display: grid;
  place-items: center;
}
.banner-title {
  font-size: 14px;
  font-weight: 650;
  margin-bottom: 2px;
}
.practice-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.review-picker {
  margin-bottom: 14px;
}
.review-picker-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.review-picker-head .section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}
.review-picker-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin: 10px 0;
}
.review-option-list {
  max-height: 260px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: #fbfcff;
}
.review-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-bottom: 1px solid #eef0f6;
  font-size: 12px;
  cursor: pointer;
}
.review-option:last-child {
  border-bottom: 0;
}
.review-option:hover {
  background: #f5f6ff;
}
.review-option.selected {
  background: #f0f0ff;
}
.review-option input {
  accent-color: var(--accent);
  flex-shrink: 0;
}
.review-option-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review-due {
  color: #b45309;
  font-size: 10.5px;
  flex-shrink: 0;
}
.review-picker-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}
.review-picker-empty {
  padding: 18px 8px;
  text-align: center;
}
.pool-hint {
  margin: 10px 0 12px;
  font-size: 12.5px;
  color: var(--text-2);
  background: #f8f9fd;
  border: 1px solid #eef0f6;
  border-radius: 8px;
  padding: 8px 10px;
}
.range {
  width: 100%;
  accent-color: var(--accent);
  margin-top: 6px;
}
.btn-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.session-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.session-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 0;
  border-bottom: 1px solid #f2f4f9;
}
.session-row:last-child {
  border-bottom: 0;
}
.session-title {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.run-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.progress-track {
  height: 5px;
  background: #eef0f6;
  border-radius: 999px;
  overflow: hidden;
  margin-bottom: 16px;
}
.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, #6366f1, #8b5cf6);
  transition: width 0.25s;
}
.run-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 16px;
  align-items: start;
}
.question-pane {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.question-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.question-image img {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: #fff;
}
.question-text {
  font-size: 13px;
  line-height: 1.85;
  color: var(--text);
  white-space: pre-wrap;
  background: var(--surface-2);
  border-radius: 8px;
  padding: 10px 12px;
  max-height: 220px;
  overflow: auto;
}
.answer-block {
  border-top: 1px dashed #d8dcee;
  padding-top: 12px;
}
.answer-title {
  font-size: 12px;
  font-weight: 650;
  color: #0f7d52;
  margin-bottom: 8px;
}
.answer-image {
  width: 100%;
  border: 1px solid #d8ecdf;
  border-radius: 8px;
}
.answer-text {
  font-size: 13px;
  line-height: 1.9;
  white-space: pre-wrap;
}
.judge-pane {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  position: sticky;
  top: 0;
}
.judge-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
  margin: 4px 0;
}
.judge-toggle {
  justify-content: center;
}
.judge-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--border);
  background: #fff;
  border-radius: 10px;
  padding: 11px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.14s;
  flex-wrap: wrap;
}
.judge-btn:hover {
  transform: translateY(-1px);
}
.judge-btn.right {
  border-color: #cfeddd;
  color: #0f7d52;
  background: #f4fbf7;
}
.judge-btn.right:hover {
  border-color: #9dd9bb;
}
.judge-btn.partial {
  border-color: #f8e3c2;
  color: #a9660a;
  background: #fffbf3;
}
.judge-btn.wrong {
  border-color: #f7d3d5;
  color: #c02b31;
  background: #fff7f7;
}
.judge-tip {
  width: 100%;
  font-size: 10.5px;
  font-weight: 400;
  color: var(--text-3);
}
.judge-stats {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-3);
  text-align: center;
}
.result-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
}
.result-card {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 16px;
  text-align: center;
}
.result-num {
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.5px;
}
.result-num.ok {
  color: #0f7d52;
}
.result-num.warn {
  color: #a9660a;
}
.result-num.bad {
  color: #c02b31;
}
.result-cap {
  font-size: 11.5px;
  color: var(--text-3);
  margin-top: 2px;
}
.result-list {
  display: flex;
  flex-direction: column;
}
.result-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid #f2f4f9;
  font-size: 12.5px;
}
.result-row:last-child {
  border-bottom: 0;
}
.result-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #cbd2e1;
  flex-shrink: 0;
}
.result-dot.right {
  background: #10b981;
}
.result-dot.partial {
  background: #f59e0b;
}
.result-dot.wrong {
  background: #ef4444;
}
.mastery-badge {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
}
.mastery-badge.mastery-0 {
  background: #fdeced;
  color: #c02b31;
}
.mastery-badge.mastery-1 {
  background: #fff6e6;
  color: #a9660a;
}
.mastery-badge.mastery-2 {
  background: #e9f7f0;
  color: #0f7d52;
}
.spin {
  animation: spin 0.8s linear infinite;
}
@media (max-width: 1080px) {
  .practice-grid,
  .run-body {
    grid-template-columns: minmax(0, 1fr);
  }
  .judge-pane {
    position: static;
  }
}
</style>
