<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { AlertTriangle, CalendarRange, Clock, Copy, Database, Download, Loader2, RotateCcw, Sparkles, TrendingUp } from 'lucide-vue-next'
import { isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import AppModal from '../components/AppModal.vue'
import { clearStatsRange, setActiveStudent, setStatsRange, state, ui } from '../store'
import { MASTERY_META } from '../types'
import {
  byErrorTag,
  byKnowledge,
  byStudent,
  normalizeRange,
  overview,
  percent,
  rangeDays,
  rangeLabel,
  scopeByRange,
  weeklyTrend
} from '../utils/stats'
import { addDays, todayKey } from '../utils/practice'
import { generateStatsReport, type ReportSample, type StatsReportInput } from '../utils/report'
import { copyText } from '../utils/clipboard'
import { downloadBlob } from '../utils/image'
import { blobToBase64 } from '../utils/base64'
import { writeFileAt } from '../utils/storage'
import { buildStudentExcel } from '../utils/studentExcel'
import { toast } from '../composables/toast'

/* ---------------- 统计范围 ---------------- */

/** 持久化的统计范围（存于 settings，重启后仍生效；null 表示全部时间） */
const range = computed(() => normalizeRange(state.settings.statsRange))

const fromValue = computed(() => range.value?.from ?? '')
const toValue = computed(() => range.value?.to ?? '')
const rangeActive = computed(() => range.value != null)
const rangeDayCount = computed(() => rangeDays(range.value))
const rangeText = computed(() => rangeLabel(range.value))

async function applyRange(next: { from: string; to: string }) {
  const normalized = normalizeRange(next)
  const swapped = !!next.from && !!next.to && next.from > next.to
  await setStatsRange(normalized)
  if (swapped) toast('起始时间晚于结束时间，已自动对调', 'info', 2800)
}

function onFromChange(event: Event) {
  void applyRange({ from: (event.target as HTMLInputElement).value, to: toValue.value })
}

function onToChange(event: Event) {
  void applyRange({ from: fromValue.value, to: (event.target as HTMLInputElement).value })
}

type PresetKey = 'month' | 'd30' | 'term' | 'all'

/** 常用区间：本月 / 近 30 天 / 本学期 / 全部（全部 = 清空范围） */
async function usePreset(key: PresetKey) {
  if (key === 'all') {
    await clearStatsRange()
    toast('已清空统计范围，恢复为全部时间', 'success', 2600)
    return
  }
  const today = todayKey()
  if (key === 'd30') {
    await applyRange({ from: addDays(today, -29), to: today })
    return
  }
  if (key === 'month') {
    await applyRange({ from: `${today.slice(0, 7)}-01`, to: today })
    return
  }
  // 学期：9 月后算秋季学期起点，2-8 月算春季学期起点，1 月回退到上一年 9 月
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  const termStart = month >= 9 ? `${year}-09-01` : month >= 2 ? `${year}-02-01` : `${year - 1}-09-01`
  await applyRange({ from: termStart, to: today })
}

/* ---------------- 统计口径 ---------------- */

/** 学员维度（范围之外的基础集） */
const base = computed(() => {
  const studentId = ui.activeStudentId
  const questions = studentId == null ? state.questions : state.questions.filter((q) => q.student_id === studentId)
  const ids = new Set(questions.map((q) => q.id))
  const attempts = state.attempts.filter((a) => ids.has(a.question_id))
  const papers = studentId == null ? state.papers : state.papers.filter((p) => p.student_id === studentId)
  const sessions = studentId == null ? state.sessions : state.sessions.filter((s) => s.student_id === studentId)
  return { questions, attempts, papers, sessions }
})

/** 学员 + 时间范围：统计页所有指标都基于它 */
const scoped = computed(() => scopeByRange(base.value, range.value))

/** 学员对比表用全体数据，但同样受时间范围约束 */
const allScoped = computed(() =>
  scopeByRange(
    { questions: state.questions, attempts: state.attempts, sessions: state.sessions, papers: state.papers },
    range.value
  )
)

const summary = computed(() =>
  overview(scoped.value.questions, scoped.value.attempts, scoped.value.papers, scoped.value.sessions)
)
const knowledge = computed(() => byKnowledge(scoped.value.questions, scoped.value.attempts))
const tags = computed(() => byErrorTag(scoped.value.questions))
const trend = computed(() => weeklyTrend(scoped.value.questions, scoped.value.attempts, 8))
const studentRows = computed(() => byStudent(allScoped.value.questions, allScoped.value.attempts))

const maxTrend = computed(() => Math.max(3, ...trend.value.map((b) => Math.max(b.added, b.mastered))))
const maxTag = computed(() => Math.max(1, ...tags.value.map((t) => t.count)))

/** 重点攻坚：仍有待攻克（未掌握/半懂）且数量多、掌握率低的知识点 */
const focus = computed(() =>
  knowledge.value
    .filter((row) => row.pending > 0)
    .sort((a, b) => b.pending - a.pending || a.masteryRate - b.masteryRate || b.wrongCount - a.wrongCount)
    .slice(0, 6)
)

/** 当前全部待攻克（未掌握 + 半懂）题数，不受统计时间范围限制 */
const pendingCount = computed(() => base.value.questions.filter((q) => q.mastery !== 2).length)
const pendingUnmastered = computed(() => base.value.questions.filter((q) => q.mastery === 0).length)
const pendingHalf = computed(() => base.value.questions.filter((q) => q.mastery === 1).length)
const hasData = computed(() => scoped.value.questions.length > 0)

function barHeight(value: number): string {
  return `${Math.max(2, Math.round((value / maxTrend.value) * 100))}%`
}

function accuracyOf(row: { count: number; mastered: number }): number {
  return row.count ? row.mastered / row.count : 0
}

async function pick(studentId: number | null) {
  await setActiveStudent(studentId)
}

/* ---------------- 学情 Excel 导出 ---------------- */

const excelBusy = ref(false)

/** 导出当前学员 + 当前时间范围口径的学情表：知识点统计、掌握率、错题明细、每次重做记录 */
async function exportExcel() {
  if (excelBusy.value) return
  if (!hasData.value) {
    toast('当前范围内没有错题数据，换个时间段，或点「全部」后再导出', 'warning', 4600)
    return
  }
  excelBusy.value = true
  try {
    const student = ui.activeStudentId == null ? null : state.students.find((s) => s.id === ui.activeStudentId)
    const studentName = ui.activeStudentId == null ? '全部学员' : student?.name ?? '未指定学员'
    const scopeLabel = `${rangeText.value}${rangeDayCount.value ? `（${rangeDayCount.value} 天）` : ''}`
    const { blob, filename } = await buildStudentExcel({
      studentName,
      gradeLabel: student?.grade ?? '',
      scopeLabel,
      questions: scoped.value.questions,
      attempts: scoped.value.attempts,
      sessions: scoped.value.sessions,
      papers: scoped.value.papers,
      allQuestions: state.questions,
      allPapers: state.papers,
      generatedAt: new Date().toLocaleString('zh-CN', { hour12: false })
    })
    if (isTauri()) {
      const path = await save({ defaultPath: filename, filters: [{ name: 'Excel', extensions: ['xlsx'] }] })
      if (!path) return
      await writeFileAt(path, await blobToBase64(blob))
      toast(`已导出学情表：${path}`, 'success', 4600)
    } else {
      downloadBlob(blob, filename)
      toast(`已导出「${filename}」`, 'success', 4200)
    }
  } catch (error) {
    toast('导出 Excel 失败：' + ((error as Error).message || '未知错误'), 'error', 5200)
  } finally {
    excelBusy.value = false
  }
}

/* ---------------- AI 分析报告 ---------------- */

const reportOpen = ref(false)
const reportBusy = ref(false)
const reportText = ref('')
const reportError = ref('')
const reportScope = ref('')

/** 报告里的题目样本：只取范围内的题，最多 24 条，兼顾覆盖度与 token */
const samples = computed<ReportSample[]>(() =>
  [...scoped.value.questions]
    .sort((a, b) => (b.wrong_count || 0) - (a.wrong_count || 0) || a.mastery - b.mastery)
    .slice(0, 24)
    .map((q) => ({
      text: q.text || '',
      questionType: q.question_type || '未分类',
      knowledge: q.knowledge ?? [],
      errorTags: q.error_tags ?? [],
      mastery: q.mastery ?? 0,
      wrongCount: q.wrong_count || 0
    }))
)

function buildReportInput(): StatsReportInput {
  const studentName =
    ui.activeStudentId == null
      ? '全部学员'
      : state.students.find((s) => s.id === ui.activeStudentId)?.name ?? '未指定学员'
  return {
    studentName,
    range: range.value,
    summary: summary.value,
    knowledge: knowledge.value,
    tags: tags.value,
    focus: focus.value,
    trend: trend.value,
    pendingCount: pendingCount.value,
    samples: samples.value,
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false })
  }
}

function reportScopeOf(): string {
  const studentName =
    ui.activeStudentId == null
      ? '全部学员'
      : state.students.find((s) => s.id === ui.activeStudentId)?.name ?? '未指定学员'
  return `${studentName} · ${rangeText.value}${rangeDayCount.value ? `（${rangeDayCount.value} 天）` : ''}`
}

async function runAnalyze() {
  if (reportBusy.value) return
  if (!state.settings.ai.baseUrl.trim()) {
    toast('请先在「设置」里填写 AI 接口地址，再生成分析报告', 'warning', 4200)
    return
  }
  if (!hasData.value) {
    toast('当前范围内没有错题数据，换个时间段，或点「全部」用全部数据分析', 'warning', 4600)
    return
  }
  reportScope.value = reportScopeOf()
  reportOpen.value = true
  reportBusy.value = true
  reportError.value = ''
  reportText.value = ''
  try {
    reportText.value = await generateStatsReport(state.settings.ai, buildReportInput())
  } catch (error) {
    reportError.value = (error as Error).message || '生成失败，请稍后重试'
    toast('AI 分析失败：' + reportError.value, 'error', 6000)
  } finally {
    reportBusy.value = false
  }
}

/** 简单分节渲染：只认标题/列表/段落，全部用插值输出，不解析 HTML */
interface ReportLine {
  kind: 'h' | 'li' | 'p'
  text: string
}

const reportLines = computed<ReportLine[]>(() => {
  const lines: ReportLine[] = []
  for (const raw of reportText.value.split('\n')) {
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

async function copyReport() {
  if (!reportText.value) return
  const ok = await copyText(reportText.value)
  toast(
    ok ? '报告已复制，可直接粘贴到微信或 Word' : '复制失败，可手动选中文本后按 Ctrl+C',
    ok ? 'success' : 'warning',
    3200
  )
}

// 换学员或换范围后，上一份报告不再对应当前口径，直接作废
watch([() => range.value?.from, () => range.value?.to, () => ui.activeStudentId], () => {
  if (reportBusy.value) return
  reportText.value = ''
  reportError.value = ''
})
</script>

<template>
  <div class="view">
    <div class="workspace stats-page">
      <div class="page-head">
        <div>
          <p>基于错题录入与掌握度登记汇总：待攻克题数、掌握率、反复错题、错因分布与近 8 周新增/攻克趋势。</p>
        </div>
        <select v-model.number="ui.activeStudentId" class="select" style="width: 168px" @change="pick(ui.activeStudentId)">
          <option :value="null">全部学员</option>
          <option v-for="s in state.students" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </div>

      <div class="range-bar">
        <div class="range-main">
          <span class="range-title"><CalendarRange :size="14" /> 统计范围</span>
          <input class="input date-input" type="date" :value="fromValue" @change="onFromChange" />
          <span class="range-to">至</span>
          <input class="input date-input" type="date" :value="toValue" @change="onToChange" />
          <div class="range-presets">
            <button class="btn btn-ghost btn-sm" @click="usePreset('month')">本月</button>
            <button class="btn btn-ghost btn-sm" @click="usePreset('d30')">近 30 天</button>
            <button class="btn btn-ghost btn-sm" @click="usePreset('term')">本学期</button>
            <button class="btn btn-ghost btn-sm" :disabled="!rangeActive" @click="usePreset('all')">
              <RotateCcw :size="12" /> 全部
            </button>
          </div>
        </div>
        <div class="range-side">
          <span class="range-chip" :class="{ active: rangeActive }">
            {{ rangeText }}{{ rangeDayCount ? ` · ${rangeDayCount} 天` : '' }}
          </span>
          <button
            class="btn btn-sm"
            :disabled="excelBusy || !hasData"
            title="导出当前学员与时间范围内的知识点统计、掌握率与每次重做记录（Excel）"
            @click="exportExcel"
          >
            <Loader2 v-if="excelBusy" :size="13" class="spin" />
            <Download v-else :size="13" />
            {{ excelBusy ? '导出中…' : '导出 Excel' }}
          </button>
          <button class="btn btn-primary btn-sm" :disabled="reportBusy" @click="runAnalyze">
            <Loader2 v-if="reportBusy" :size="13" class="spin" />
            <Sparkles v-else :size="13" />
            {{ reportBusy ? '正在分析…' : 'AI 分析' }}
          </button>
        </div>
      </div>
      <div class="range-note hint">
        范围会持久生效：本次设置后，统计页与 AI 分析都按此口径，重启软件仍保留；点「全部」即清空回全部时间。
        未设置范围时按全部数据分析。「待攻克」显示当前全量未掌握与半懂题数，不受时间范围限制。
      </div>

      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi-icon"><Database :size="16" /></div>
          <div class="kpi-num">{{ summary.total }}</div>
          <div class="kpi-cap">错题总数</div>
          <div class="kpi-sub">近 7 天新增 {{ summary.newThisWeek }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-icon warn"><Clock :size="16" /></div>
          <div class="kpi-num warn">{{ pendingCount }}</div>
          <div class="kpi-cap">待攻克<span class="kpi-tip">当前全部</span></div>
          <div class="kpi-sub">未掌握 {{ pendingUnmastered }} · 半懂 {{ pendingHalf }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-icon ok"><TrendingUp :size="16" /></div>
          <div class="kpi-num ok">{{ percent(accuracyOf({ count: summary.total, mastered: summary.mastered })) }}</div>
          <div class="kpi-cap">掌握率</div>
          <div class="kpi-sub">已掌握 {{ summary.mastered }} · 近 7 天攻克 {{ summary.fixedThisWeek }}</div>
        </div>
        <div class="kpi">
          <div class="kpi-icon warn"><AlertTriangle :size="16" /></div>
          <div class="kpi-num">{{ summary.repeated }}</div>
          <div class="kpi-cap">反复错题<span class="kpi-tip">错 ≥ 2 次</span></div>
          <div class="kpi-sub">平均每题错 {{ summary.avgWrong.toFixed(1) }} 次 · 已登记 {{ summary.sessionCount }} 份重做单</div>
        </div>
      </div>

      <div class="stats-grid">
        <div class="card card-pad">
          <div class="section-title">近 8 周新增与攻克趋势</div>
          <div class="chart-legend">
            <span><i class="dot added" /> 新增错题</span>
            <span><i class="dot attempts" /> 攻克掌握</span>
          </div>
          <div class="chart">
            <div v-for="(bucket, index) in trend" :key="index" class="chart-col">
              <div class="bars">
                <div class="bar added" :style="{ height: barHeight(bucket.added) }" :title="`新增 ${bucket.added} 题`" />
                <div class="bar attempts" :style="{ height: barHeight(bucket.mastered) }" :title="`攻克掌握 ${bucket.mastered} 题`" />
              </div>
              <div class="chart-label">{{ bucket.label }}</div>
              <div class="chart-acc">{{ bucket.added || bucket.mastered ? `+${bucket.added}/${bucket.mastered}` : '—' }}</div>
            </div>
          </div>
        </div>

        <div class="card card-pad">
          <div class="section-title">错因分布</div>
          <div v-if="!tags.length" class="hint" style="padding: 18px 0; text-align: center">
            还没有错因标签。可在题库中对题目打错因，这里是分析薄弱环节的依据。
          </div>
          <div v-else class="tag-bars">
            <div v-for="tag in tags.slice(0, 8)" :key="tag.tag" class="tag-bar">
              <span class="tag-name">{{ tag.tag }}</span>
              <div class="tag-track">
                <div class="tag-fill" :style="{ width: `${Math.round((tag.count / maxTag) * 100)}%` }" />
              </div>
              <span class="tag-count">{{ tag.count }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="card card-pad" style="margin-top: 16px">
        <div class="section-title">知识点掌握情况</div>
        <div v-if="!knowledge.length" class="hint" style="padding: 18px 0; text-align: center">还没有知识点数据。</div>
        <table v-else class="stat-table">
          <thead>
            <tr>
              <th>知识点</th>
              <th>错题数</th>
              <th>待攻克</th>
              <th>已掌握</th>
              <th>掌握率</th>
              <th>累计做错</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in knowledge.slice(0, 15)" :key="row.name">
              <td>{{ row.name }}</td>
              <td>{{ row.count }}</td>
              <td :style="{ color: row.pending ? '#c02b31' : 'var(--text-3)' }">{{ row.pending }}</td>
              <td>{{ row.mastered }}</td>
              <td>
                <div class="mini-track"><div class="mini-fill" :style="{ width: `${Math.round(row.masteryRate * 100)}%` }" /></div>
                {{ percent(row.masteryRate) }}
              </td>
              <td>{{ row.wrongCount }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="stats-grid" style="margin-top: 16px">
        <div class="card card-pad">
          <div class="section-title">重点攻坚（待攻克多且掌握率低）</div>
          <div v-if="!focus.length" class="hint" style="padding: 18px 0; text-align: center">当前范围内没有待攻克知识点。</div>
          <div v-else class="focus-list">
            <div v-for="row in focus" :key="row.name" class="focus-row">
              <span class="focus-name">{{ row.name }}</span>
              <span class="badge badge-rose">待攻克 {{ row.pending }} 题</span>
              <span class="hint">掌握率 {{ percent(row.masteryRate) }} · 错 {{ row.wrongCount }} 次</span>
            </div>
          </div>
        </div>

        <div class="card card-pad">
          <div class="section-title">学员对比</div>
          <table class="stat-table compact">
            <thead>
              <tr>
                <th>学员</th>
                <th>错题</th>
                <th>待攻克</th>
                <th>掌握率</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in studentRows" :key="String(row.studentId)">
                <td>{{ row.name }}</td>
                <td>{{ row.total }}</td>
                <td>{{ row.pending }}</td>
                <td>{{ percent(accuracyOf({ count: row.total, mastered: row.mastered })) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="mastery-legend hint">
        <span v-for="(meta, level) in MASTERY_META" :key="level" style="display: inline-flex; align-items: center; gap: 4px">
          <i class="dot" :style="{ background: Number(level) === 0 ? '#ef4444' : Number(level) === 1 ? '#f59e0b' : '#10b981' }" />
          {{ meta.label }}
        </span>
      </div>
    </div>

    <AppModal v-if="reportOpen" title="学情分析报告" :width="820" @close="reportOpen = false">
      <template #description>
        {{ reportScope }} · 由 AI 依据当前范围内的数据生成，内容可直接复制给家长或存档。
      </template>

      <div v-if="reportBusy" class="report-loading">
        <Loader2 :size="18" class="spin" />
        <div>
          <div class="report-loading-title">正在生成分析报告…</div>
          <div class="hint">会把错因分布、知识点掌握、重点攻坚等数据整理成文字，通常需要 10~30 秒。</div>
        </div>
      </div>

      <div v-else-if="reportError" class="report-error">
        <div class="report-error-title">生成失败</div>
        <div class="report-error-msg">{{ reportError }}</div>
        <div class="hint">可检查「设置」里的接口地址、模型与密钥，或稍后点「重试」。</div>
      </div>

      <article v-else class="report-body">
        <template v-for="(line, index) in reportLines" :key="index">
          <h4 v-if="line.kind === 'h'" class="report-h">{{ line.text }}</h4>
          <div v-else-if="line.kind === 'li'" class="report-li"><i class="report-dot" />{{ line.text }}</div>
          <p v-else class="report-p">{{ line.text }}</p>
        </template>
      </article>

      <template #actions>
        <button class="btn" @click="reportOpen = false">关闭</button>
        <button v-if="reportError" class="btn" :disabled="reportBusy" @click="runAnalyze">
          <RotateCcw :size="13" /> 重试
        </button>
        <button v-else class="btn" :disabled="reportBusy" @click="runAnalyze">
          <Sparkles :size="13" /> 重新生成
        </button>
        <button class="btn btn-primary" :disabled="!reportText || reportBusy" @click="copyReport">
          <Copy :size="13" /> 复制全文
        </button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.stats-page {
  overflow: auto;
}
.range-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 12px;
}
.range-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.range-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
}
.date-input {
  width: 150px;
  height: 30px;
  padding: 0 8px;
  font-size: 12px;
}
.range-to {
  font-size: 12px;
  color: var(--text-3);
}
.range-presets {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: 2px;
  padding-left: 8px;
  border-left: 1px dashed var(--border);
}
.range-side {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.range-chip {
  font-size: 11.5px;
  color: var(--text-3);
  background: #f4f6fb;
  border: 1px solid #eaedf5;
  border-radius: 999px;
  padding: 3px 10px;
  white-space: nowrap;
}
.range-chip.active {
  color: #4338ca;
  background: #eef1ff;
  border-color: #dcdefb;
}
.range-note {
  margin: 7px 2px 14px;
  line-height: 1.7;
}
.kpi-tip {
  margin-left: 4px;
  font-size: 10px;
  color: #a9660a;
  background: #fff6e6;
  border-radius: 4px;
  padding: 1px 4px;
}
.report-body {
  max-height: 56vh;
  overflow: auto;
  padding-right: 4px;
}
.report-h {
  font-size: 13.5px;
  font-weight: 700;
  margin: 16px 0 6px;
  color: var(--text);
}
.report-h:first-child {
  margin-top: 2px;
}
.report-li {
  position: relative;
  padding-left: 14px;
  font-size: 12.5px;
  line-height: 1.85;
  color: var(--text-2);
}
.report-dot {
  position: absolute;
  left: 4px;
  top: 9px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #8b84f2;
}
.report-p {
  font-size: 12.5px;
  line-height: 1.85;
  color: var(--text-2);
  margin: 4px 0;
}
.report-loading {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 26px 4px;
  color: var(--text-2);
}
.report-loading-title {
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 4px;
}
.report-error {
  border: 1px solid #f6d5d5;
  background: #fdf3f3;
  border-radius: 10px;
  padding: 12px 14px;
}
.report-error-title {
  font-size: 12.5px;
  font-weight: 700;
  color: #c02b31;
  margin-bottom: 4px;
}
.report-error-msg {
  font-size: 12.5px;
  color: #8a3a3a;
  line-height: 1.7;
  margin-bottom: 6px;
  word-break: break-word;
}
.spin {
  animation: spin 0.8s linear infinite;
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
  max-width: 660px;
}
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
}
.kpi {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 14px 16px;
}
.kpi-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #eef0ff;
  color: #4f46e5;
  display: grid;
  place-items: center;
  margin-bottom: 8px;
}
.kpi-icon.warn {
  background: #fff6e6;
  color: #a9660a;
}
.kpi-icon.ok {
  background: #e9f7f0;
  color: #0f7d52;
}
.kpi-num {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.5px;
}
.kpi-num.warn {
  color: #c02b31;
}
.kpi-num.ok {
  color: #0f7d52;
}
.kpi-cap {
  font-size: 12px;
  color: var(--text-2);
  margin-top: 1px;
}
.kpi-sub {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 4px;
}
.stats-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 16px;
  margin-top: 16px;
  align-items: start;
}
.chart-legend {
  display: flex;
  gap: 14px;
  font-size: 11.5px;
  color: var(--text-3);
  margin-bottom: 10px;
}
.chart-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}
.dot.added,
.bar.added {
  background: #a5b4fc;
}
.dot.attempts,
.bar.attempts {
  background: #6366f1;
}
.dot.acc {
  background: #10b981;
}
.chart {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  height: 176px;
}
.chart-col {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  height: 100%;
  justify-content: flex-end;
}
.bars {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  height: 132px;
  width: 100%;
  justify-content: center;
}
.bar {
  width: 10px;
  border-radius: 3px 3px 0 0;
  transition: height 0.3s;
  min-height: 2px;
}
.chart-label {
  font-size: 10px;
  color: var(--text-3);
  margin-top: 6px;
}
.chart-acc {
  font-size: 10px;
  color: #0f7d52;
  font-weight: 600;
}
.tag-bars {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.tag-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tag-name {
  width: 66px;
  font-size: 12px;
  color: var(--text-2);
  flex-shrink: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tag-track {
  flex: 1;
  height: 7px;
  background: #f1f3fa;
  border-radius: 999px;
  overflow: hidden;
}
.tag-fill {
  height: 100%;
  background: linear-gradient(90deg, #a78bfa, #8b5cf6);
  border-radius: 999px;
}
.tag-count {
  width: 22px;
  text-align: right;
  font-size: 11.5px;
  color: var(--text-3);
}
.stat-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.stat-table th {
  text-align: left;
  font-weight: 600;
  color: var(--text-3);
  font-size: 11.5px;
  padding: 7px 8px;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.stat-table td {
  padding: 8px;
  border-bottom: 1px solid #f4f6fa;
  color: var(--text);
}
.stat-table tr:last-child td {
  border-bottom: 0;
}
.stat-table.compact td,
.stat-table.compact th {
  padding: 6px 6px;
}
.mini-track {
  display: inline-block;
  width: 54px;
  height: 5px;
  background: #f1f3fa;
  border-radius: 999px;
  overflow: hidden;
  vertical-align: middle;
  margin-right: 6px;
}
.mini-fill {
  height: 100%;
  background: #10b981;
  border-radius: 999px;
}
.focus-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.focus-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid #f4f6fa;
  font-size: 12.5px;
}
.focus-row:last-child {
  border-bottom: 0;
}
.focus-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mastery-legend {
  display: flex;
  gap: 14px;
  margin-top: 14px;
}
@media (max-width: 1080px) {
  .kpi-grid {
    grid-template-columns: repeat(2, 1fr);
  }
  .stats-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
