import type { AiSettings, StatsRange } from '../types'
import { chat, type ChatMessage } from './ai'
import { getPrompt } from './prompts'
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

/** 重做单点评固定分节 */
export const CHECKIN_SECTIONS = ['一、本次巩固情况', '二、主要薄弱点与错因', '三、结合评语的针对性诊断', '四、下节课巩固建议']

/** 追加到系统提示词末尾的输出约束：即使老师自定义了提示词，也始终生效 */
const REPORT_OUTPUT_RULES = [
  '【输出约束（必须遵守）】',
  '1. 只输出最终分析正文：不要输出思考过程、推理步骤、分析计划、自我检查、草稿或“我们先来看…”这类过程性文字，不要复述指令；',
  '2. 必须完整覆盖下面五个小节，按顺序输出，标题逐字一致，不得缺节、不得合并、不得只写部分内容；某一节确实没有数据时，也要保留该节并写明「暂无数据」再给出该维度下可执行的建议；',
  '3. 每节都要落到具体数字、知识点或题目上：整体数据、近 8 周趋势、错因分布、知识点掌握、重点攻坚与题目样本中与结论相关的信息都要用上，不能只挑一两条泛泛而谈；',
  '4. 直接输出 Markdown 正文，不要用代码块包裹，不要写开场白与结束语。'
].join('\n')

const CHECKIN_OUTPUT_RULES = [
  '【输出约束（必须遵守）】',
  '1. 只输出最终点评正文：不要输出思考过程、推理步骤、分析计划、自我检查、草稿或“我们先来看…”这类过程性文字，不要复述指令；',
  '2. 必须完整覆盖下面四个小节，按顺序输出，标题逐字一致，不得缺节、不得合并；某一节确实没有数据时，也要保留该节并写明「暂无数据」再给出建议；',
  '3. 本次掌握汇总、逐题结果、错因、知识点与教师评语都要用到，不能遗漏关键信息；',
  '4. 直接输出 Markdown 正文，不要用代码块包裹，不要写开场白与结束语。'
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

  const tagLines = tags.slice(0, 12).map((tag) => `${tag.tag}：${tag.count} 道（占 ${percent(tag.ratio)}）`)
  const restTags = tags.slice(12)
  if (restTags.length) {
    const restCount = restTags.reduce((sum, tag) => sum + tag.count, 0)
    tagLines.push(`其余 ${restTags.length} 种错因合计 ${restCount} 道`)
  }

  const knowledgeLines = knowledge
    .slice(0, 16)
    .map(
      (row) =>
        `${row.name}：错题 ${row.count} 道，待攻克 ${row.pending} 道，已掌握 ${row.mastered} 道（掌握率 ${percent(row.masteryRate)}），累计做错 ${row.wrongCount} 次`
    )
  const restKnowledge = knowledge.slice(16)
  if (restKnowledge.length) {
    const restCount = restKnowledge.reduce((sum, row) => sum + row.count, 0)
    const restPending = restKnowledge.reduce((sum, row) => sum + row.pending, 0)
    knowledgeLines.push(`其余 ${restKnowledge.length} 个知识点合计错题 ${restCount} 道、待攻克 ${restPending} 道`)
  }

  const focusLines = focus
    .slice(0, 8)
    .map((row) => `${row.name}：共 ${row.count} 题，待攻克 ${row.pending} 题，掌握率 ${percent(row.masteryRate)}，累计做错 ${row.wrongCount} 次`)

  const sampleLines = samples
    .slice(0, 24)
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
    `【错因分布（共 ${tags.length} 种）】`,
    sectionList(tagLines, '题目尚未标注错因，可结合题目样本与知识点推断，但要说明这是推测'),
    '',
    `【知识点掌握（共 ${knowledge.length} 个，按错题数排序）】`,
    sectionList(knowledgeLines, '题目尚未标注知识点'),
    '',
    '【系统判定的重点攻坚（待攻克多且掌握率低）】',
    sectionList(focusLines, '暂无待攻克重点项'),
    '',
    `【题目样本（共 ${samples.length} 条，优先展示做错次数多、掌握度低的题）】`,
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

  return { system: `${getPrompt('statsReport')}\n\n${REPORT_OUTPUT_RULES}`, user }
}

/* ---------------- 分节校验与补全 ---------------- */

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 一节标题的宽松匹配：兼容 ## / ###、**加粗**、顿号或点号、末尾冒号，以及标题后同一行的正文 */
function sectionMatcher(title: string): RegExp {
  const parts = title.split('、')
  const num = parts[0] ?? ''
  const name = parts.slice(1).join('、')
  return new RegExp(
    `^\\s{0,3}(?:#{1,6}\\s*)?(?:\\*\\*)?\\s*${escapeRegex(num)}\\s*[、.．]\\s*${escapeRegex(name)}\\s*(?:\\*\\*)?\\s*[:：]?\\s*(.*)$`
  )
}

/**
 * 按固定标题把模型输出切成小节。
 * 首个标题之前的文字（寒暄、思考过程、复述指令等）一律丢弃；标题存在但没有正文的小节视为缺失。
 */
export function parseReportSections(text: string, titles: string[]): Map<string, string> {
  const matchers = titles.map((title) => ({ title, re: sectionMatcher(title) }))
  const bodies = new Map<string, string[]>()
  let current: string | null = null
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    let matched = false
    for (const { title, re } of matchers) {
      const match = line.match(re)
      if (!match) continue
      current = title
      const inline = (match[1] ?? '').replace(/\*\*/g, '').trim()
      bodies.set(title, inline ? [inline] : [])
      matched = true
      break
    }
    if (matched) continue
    if (current) bodies.get(current)!.push(line)
  }
  const result = new Map<string, string>()
  for (const title of titles) {
    const body = (bodies.get(title) ?? []).join('\n').trim()
    if (body) result.set(title, body)
  }
  return result
}

/** 按固定顺序把小节拼回 Markdown */
export function renderReportSections(sections: Map<string, string>, titles: string[]): string {
  return titles
    .filter((title) => sections.has(title))
    .map((title) => `## ${title}\n${sections.get(title)!.trim()}`)
    .join('\n\n')
    .trim()
}

interface CompleteReportOptions {
  system: string
  user: string
  sections: string[]
  maxTokens: number
}

/**
 * 请求 AI 生成分节报告，并保证：
 * 1. 只返回最终正文（思考过程、开场白在分节解析时被丢弃）；
 * 2. 规定小节缺失时自动发起补全请求（最多两轮），按固定顺序合并；
 * 3. 补全后仍缺节时，在文末明确标注缺失小节，而不是悄悄少写一段。
 */
async function requestCompleteReport(config: AiSettings, options: CompleteReportOptions): Promise<string> {
  const { system, user, sections: titles } = options
  const requestOptions = { maxTokens: options.maxTokens, temperature: 0.3, timeoutMs: 180000 }

  const first = await chat(
    config,
    [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    requestOptions
  )

  let sections = parseReportSections(first, titles)
  let missing = titles.filter((title) => !sections.has(title))

  // 第一次完全没按小节输出（例如只给了自由文本或残留了思考过程）：整车重来一次
  if (!sections.size) {
    const retried = await chat(
      config,
      [
        { role: 'system', content: system },
        { role: 'user', content: `${user}\n\n注意：只输出最终报告正文，必须包含以上全部小节，使用规定的 Markdown 二级标题，不要输出思考过程或解释。` }
      ],
      requestOptions
    )
    const retriedSections = parseReportSections(retried, titles)
    if (retriedSections.size) {
      sections = retriedSections
      missing = titles.filter((title) => !sections.has(title))
    } else if (retried.trim().length >= 80) {
      // 用了自定义提示词、本来就不分节的场景：正文足够完整才保留，避免把简短拒答当成报告
      return retried.trim()
    } else {
      throw new Error('AI 未能按小节输出分析结果，请稍后重试，或在「设置」中换用更稳定的模型')
    }
  }

  // 仍缺小节：只让模型补写缺失部分，最多两轮，补齐后按固定顺序合并
  for (let round = 0; round < 2 && missing.length; round += 1) {
    const currentText = renderReportSections(sections, titles)
    const followUp = [
      currentText
        ? '上面这份报告缺少以下小节，请只补写这些小节（不要重复已有小节，不要输出思考过程或解释）：'
        : '请输出完整报告，必须包含以下小节：',
      missing.map((title) => `## ${title}`).join('\n'),
      '',
      '要求：每个缺失小节都要写完整，标题使用上面的 Markdown 二级标题，包含具体数字、知识点或题目依据；若确实没有对应数据，也要写明「暂无数据」并给出可执行建议。'
    ].join('\n')
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: user },
      ...(currentText ? [{ role: 'assistant' as const, content: currentText }] : []),
      { role: 'user', content: followUp }
    ]
    const supplement = await chat(config, messages, { maxTokens: 1400, temperature: 0.3, timeoutMs: 180000 })
    const patch = parseReportSections(supplement, titles)
    for (const title of missing) {
      const body = patch.get(title)
      if (body) sections.set(title, body)
    }
    missing = titles.filter((title) => !sections.has(title))
  }

  const report = renderReportSections(sections, titles)
  if (!report) {
    throw new Error('AI 未返回可用的分析正文，请稍后重试，或在「设置」中换用更稳定的模型')
  }
  if (missing.length) {
    const names = missing.map((title) => title.replace(/^[一二三四五六七八九十]+、/, ''))
    return `${report}\n\n（说明：本次模型未输出「${names.join('」「')}」小节，可重新生成一次，或在「设置」中换用更稳定的模型。）`
  }
  return report
}

/**
 * 调用 AI 生成学情报告。
 * 失败时抛出带可读原因的错误，由调用方决定展示方式。
 */
export async function generateStatsReport(config: AiSettings, input: StatsReportInput): Promise<string> {
  const { system, user } = buildStatsPrompt(input)
  return await requestCompleteReport(config, {
    system,
    user,
    sections: REPORT_SECTIONS,
    maxTokens: 2600
  })
}

export interface CheckinAnalysisItem {
  index: number
  text: string
  questionType: string
  knowledge: string[]
  errorTags: string[]
  mastery: 0 | 1 | 2
  wrongCount: number
}

export interface CheckinAnalysisInput {
  studentName: string
  title: string
  checkedInAt: string
  teacherComment: string
  items: CheckinAnalysisItem[]
}

/** 基于单次重做单的掌握情况与教师评语生成 AI 分析 */
export async function generateCheckinAnalysis(config: AiSettings, input: CheckinAnalysisInput): Promise<string> {
  const total = input.items.length
  const mastered = input.items.filter((item) => item.mastery === 2).length
  const half = input.items.filter((item) => item.mastery === 1).length
  const unmastered = input.items.filter((item) => item.mastery === 0).length
  const rate = total ? percent(mastered / total) : '0%'

  const itemLines = input.items.slice(0, 40).map((item) => {
    const label = MASTERY_META[item.mastery]?.label ?? '未掌握'
    return [
      `第${item.index}题 [${label}] (${item.questionType})`,
      (item.text || '图片题').slice(0, 56),
      `知识点：${item.knowledge.join('、') || '未分类'}`,
      `错因：${item.errorTags.join('、') || '无'}`,
      `累计错 ${item.wrongCount} 次`
    ].join(' | ')
  })

  const user = [
    `【学员】${input.studentName}`,
    `【重做单】${input.title}`,
    `【登记时间】${input.checkedInAt}`,
    '',
    '【本次掌握汇总】',
    `共 ${total} 题：已掌握 ${mastered} 题、半懂 ${half} 题、未掌握 ${unmastered} 题（本次掌握率 ${rate}）。`,
    '',
    '【教师评语】',
    input.teacherComment.trim() || '（教师暂未填写评语）',
    '',
    `【逐题掌握情况（共 ${total} 题）】`,
    sectionList(itemLines, '无题目明细')
  ].join('\n')

  const system = `${getPrompt('checkinAnalysis')}\n\n${CHECKIN_OUTPUT_RULES}`
  return await requestCompleteReport(config, {
    system,
    user,
    sections: CHECKIN_SECTIONS,
    maxTokens: 2000
  })
}
