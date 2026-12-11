import type { AiSettings, StatsRange } from '../types'
import { chat } from './ai'
import { percent, rangeLabel, type Bucket, type KnowledgeRow, type Overview, type TagRow } from './stats'
import { MASTERY_META } from '../types'

/** 喂给 AI 的题目样本（只取摘要，避免 token 爆炸） */
export interface ReportSample {
  text: string
  questionType: string
  knowledge: string[]
  errorTags: string[]
  mastery: number
  wrongCount: number
}

export interface StatsReportInput {
  studentName: string
  range: StatsRange | null
  summary: Overview
  knowledge: KnowledgeRow[]
  tags: TagRow[]
  focus: KnowledgeRow[]
  trend: Bucket[]
  /** 当前全量待攻克（未掌握 + 半懂）题数，不受统计时间范围限制 */
  pendingCount: number
  samples: ReportSample[]
  generatedAt: string
}

/** 报告固定分节：既保证结构统一，也方便复制到微信/Word 后仍可读 */
export const REPORT_SECTIONS = ['一、整体情况', '二、主要错因', '三、知识点掌握', '四、重点攻坚', '五、下一步建议']

const SYSTEM_PROMPT = [
  '你是一位经验丰富的一对一辅导老师兼教研员，擅长把学情数据讲给家长听。',
  '请根据用户给出的学情数据，写一份中文分析报告。',
  '硬性要求：',
  '1. 只使用数据中出现的信息，不要编造分数、排名、题型、时间等任何未提供的细节；',
  '2. 引用的数字必须与数据一致，不要自行四舍五入成不同结论；',
  '3. 语言通俗，少用术语；每条要点一句话说清「什么现象 → 可能为什么 → 怎么办」；',
  '4. 不要输出表格、代码块、HTML，不要写开场寒暄和结尾客套；',
  '5. 严格使用下面给定的五个 Markdown 二级标题，不要增删或改名。'
].join('\n')

function sectionList(items: string[], empty = '暂无数据'): string {
  return items.length ? items.join('\n') : empty
}

/** 把统计结果整理成「人话 + 数字」的提示词 */
export function buildStatsPrompt(input: StatsReportInput): { system: string; user: string } {
  const { summary, knowledge, tags, focus, trend, pendingCount, samples } = input
  const masteryRate = summary.total ? summary.mastered / summary.total : 0
  const rangeText = rangeLabel(input.range)

  const trendLines = trend
    .filter((bucket) => bucket.added || bucket.mastered)
    .map((bucket) => `${bucket.label} 当周：新增错题 ${bucket.added} 题 / 攻克掌握 ${bucket.mastered} 题`)

  const tagLines = tags.slice(0, 8).map((tag) => `${tag.tag}：${tag.count} 道（占 ${percent(tag.ratio)}）`)

  const knowledgeLines = knowledge
    .slice(0, 12)
    .map(
      (row) =>
        `${row.name}：错题 ${row.count} 道，待攻克 ${row.pending} 道，已掌握 ${row.mastered} 道（掌握率 ${percent(row.masteryRate)}），累计做错 ${row.wrongCount} 次`
    )

  const focusLines = focus
    .slice(0, 6)
    .map((row) => `${row.name}：共 ${row.count} 题，待攻克 ${row.pending} 题，掌握率 ${percent(row.masteryRate)}，累计做错 ${row.wrongCount} 次`)

  const sampleLines = samples
    .slice(0, 18)
    .map((sample, index) => {
      const parts = [
        `${index + 1}. [${sample.questionType}] ${(sample.text || '（无题干文字·图片题）').slice(0, 60)}`,
        `知识点：${sample.knowledge.join('、') || '未分类'}`,
        `错因：${sample.errorTags.join('、') || '未标注'}`,
        `掌握度：${MASTERY_META[(sample.mastery ?? 0) as 0 | 1 | 2]?.label ?? '未掌握'}`,
        `做错 ${sample.wrongCount} 次`
      ]
      return parts.join(' | ')
    })

  const user = [
    `【学员】${input.studentName}`,
    `【统计范围】${rangeText}`,
    `【报告生成时间】${input.generatedAt}`,
    '',
    '【整体数据】',
    `错题共 ${summary.total} 道：已掌握 ${summary.mastered} 道、半懂 ${summary.half} 道、未掌握 ${summary.unmastered} 道，掌握率 ${percent(masteryRate)}。`,
    `当前总计待攻克（未掌握+半懂）${pendingCount} 道（不受统计时间范围限制）。`,
    `反复错题（累计做错 ≥ 2 次）${summary.repeated} 道，平均每题做错 ${summary.avgWrong.toFixed(1)} 次。`,
    `近 7 天新增错题 ${summary.newThisWeek} 道，攻克转为已掌握 ${summary.fixedThisWeek} 道。`,
    '',
    '【近 8 周新增与攻克趋势】',
    sectionList(trendLines, '该范围内没有新增错题或攻克记录'),
    '',
    '【错因分布】',
    sectionList(tagLines, '题目尚未标注错因，可结合题目样本与知识点推断，但要说明这是推测'),
    '',
    '【知识点掌握】',
    sectionList(knowledgeLines, '题目尚未标注知识点'),
    '',
    '【系统判定的重点攻坚（待攻克多且掌握率低）】',
    sectionList(focusLines, '暂无待攻克重点项'),
    '',
    '【题目样本】',
    sectionList(sampleLines, '无题目样本'),
    '',
    '请严格按以下结构输出（Markdown 二级标题，不要增删小节）：',
    ...REPORT_SECTIONS.map((title, index) => {
      const tips = [
        '2-3 句话概括本范围的错题量、待攻克量、掌握率与反复错题情况，点出最突出的问题。',
        '按占比从高到低最多 3 条，每条写「表现 → 可能原因 → 对策」。',
        '先讲最薄弱的 2-3 个知识点，再讲相对稳固的 1-2 个，给出可验证的判断依据。',
        '列 3 条下节课最该优先重做巩固的内容，每条给出可执行建议（先补什么、重做哪些题、怎么过关）。',
        '3-5 条短句，分别写老师下节课可以做什么、家长在平时可以配合什么。'
      ]
      return `## ${title}\n（${tips[index]}）`
    })
  ].join('\n')

  return { system: SYSTEM_PROMPT, user }
}

/**
 * 调用 AI 生成学情报告。
 * 失败时抛出带可读原因的错误，由调用方决定展示方式。
 */
export async function generateStatsReport(config: AiSettings, input: StatsReportInput): Promise<string> {
  const { system, user } = buildStatsPrompt(input)
  const content = await chat(
    config,
    [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    { maxTokens: 1800, temperature: 0.4, timeoutMs: 120000 }
  )
  return content.trim()
}
