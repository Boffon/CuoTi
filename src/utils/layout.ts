import katex from 'katex'
import 'katex/contrib/mhchem'
import type { AiSettings, AnswerBlock, ContentDoc, ContentNode } from '../types'
import { chat, type ChatMessage } from './ai'
import { loadImage } from './image'
import { normalizeRecognizedDoc } from './reflow'
import { normalizeLineSpacing, normalizeTextBlock } from './text'

export type LayoutAlign = 'left' | 'center' | 'right'
export type LayoutSize = 'large' | 'normal' | 'small'

export interface LayoutStyle {
  align: LayoutAlign
  indent: number
  size: LayoutSize
  gapBefore: number
}

export type LayoutRun = { type: 'text'; text: string } | { type: 'math'; latex: string; display?: boolean }

export type LayoutBlock =
  | ({ type: 'paragraph'; runs: LayoutRun[] } & LayoutStyle)
  | ({ type: 'math'; latex: string; display: boolean } & LayoutStyle)
  | ({ type: 'image'; bbox: [number, number, number, number] | null; width: number } & LayoutStyle)

export interface LayoutResult {
  content: ContentDoc
  text: string
  warnings: string[]
  mathCount: number
  figureCount: number
  unresolved: number
}

const SYSTEM_PROMPT = [
  '你是一名试卷排版转录员。唯一任务是把图片中的题目逐行原样转录成结构化 JSON。',
  '禁止解答、改写、纠错、翻译、补充或推断图片中没有的内容。',
  '只输出 JSON，不要输出 markdown 代码块、解释或任何前后缀。'
].join('\n')

const USER_PROMPT = [
  '这是一道从试卷中裁剪出的题目。请严格按视觉行转录，输出：',
  '{"blocks":[',
  '  {"type":"line","runs":[{"type":"text","text":"10. 已知 "},{"type":"math","latex":"f(x)=x^2"}],"align":"left","indent":0,"size":"normal","gapBefore":0},',
  '  {"type":"line","runs":[{"type":"text","text":"（A）1"}],"align":"left","indent":0,"size":"normal","gapBefore":0},',
  '  {"type":"line","runs":[{"type":"text","text":"（B）2"}],"align":"left","indent":0,"size":"normal","gapBefore":0},',
  '  {"type":"line","runs":[{"type":"text","text":"（C）3"}],"align":"left","indent":0,"size":"normal","gapBefore":0},',
  '  {"type":"line","runs":[{"type":"text","text":"（D）4"}],"align":"left","indent":0,"size":"normal","gapBefore":0},',
  '  {"type":"math","latex":"d=\\sqrt{1-S}","align":"center","gapBefore":1},',
  '  {"type":"image","bbox":[0.2,0.5,0.45,0.3],"width":0.45,"align":"center","gapBefore":1}',
  ']}',
  '规则：',
  '1. 同一句话因版面宽度折成两行时，合并为一个 line；只有另起段落、另起小问或另起选项时才新建 line。',
  '2. 段落内的公式放在 runs 里，类型为 math；独立成行的公式用 type=math。',
  '3. align 用 left/center/right；indent 用 0/1/2/3，表示行首缩进几个汉字宽；size 用 large/normal/small；gapBefore 用 0/1/2/3，表示本行前空几行。',
  '4. 图形、坐标图、表格一律用 type=image：bbox 是相对整张裁剪图的归一化坐标 [x,y,w,h]，width 是图形相对裁剪图宽度（0~1），不要用文字描述图形。',
  '5. LaTeX 不要带 $、\\( \\)、\\[ \\] 定界符；化学方程式用 \\ce{}。',
  '6. 保留原文标点、题号和选项顺序；看不清的字符写成 □，不要猜测。',
  '7. 除选择题选项行外，全文不要输出空格字符：汉字、数字、字母、公式、标点之间一律不加空格（写成「第3题」「共12人」「2kg」）。',
  '8. 选择题的每个选项必须单独一个 line，且以「（A）」「（B）」「（C）」「（D）」开头；即使原卷把选项排成两列或挤在一行，也按 A/B/C/D 逐行输出，绝不要把两个以上选项放在同一行。选项文字本身的空格要保留（英文单词之间、数字与单位之间），但不要用连续空格做版面对齐。'
].join('\n')

/** 调用视觉模型识别一道题，并转换成带版式信息的结构化内容 */
export async function recognizeQuestionLayout(config: AiSettings, imageDataUrl: string): Promise<LayoutResult> {
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'text', text: USER_PROMPT },
        { type: 'image_url', image_url: { url: imageDataUrl } }
      ]
    }
  ]
  const model = (config.visionModel || '').trim() || config.model
  const raw = await chat(config, messages, {
    model,
    temperature: 0,
    maxTokens: 4096,
    timeoutMs: 90000
  })
  // 解析失败不再一律报错：DeepSeek-OCR 这类模型只输出 Markdown，
  // 按纯文本逐行录入仍然可用（只是没有图形坐标），比直接失败更有价值。
  const parsed = parseLayoutResponse(raw, model, '题目')
  const built = await buildContentDoc(parsed.blocks, imageDataUrl)
  const warnings = parsed.degraded ? [DEGRADED_HINT, ...built.warnings] : built.warnings
  // 识别结果落库前统一整理：收紧公式两侧空白 + 合并被版面宽度拆开的续行，
  // 用户拿到的是可直接使用的段落，不必再手动按 delete 拼接。
  const normalized = normalizeRecognizedDoc(built.doc)
  return {
    content: normalized.doc,
    text: docToPlainText(normalized.doc),
    warnings,
    mathCount: built.mathCount,
    figureCount: built.figureCount,
    unresolved: built.unresolved
  }
}

export interface AnswerLayoutResult {
  blocks: AnswerBlock[]
  text: string
  figureCount: number
  warnings: string[]
}

const ANSWER_SYSTEM_PROMPT = [
  '你是一名试卷参考答案排版转录员。唯一任务是把图片中的答案逐行原样转录成结构化 JSON。',
  '禁止解答、改写、纠错、补充或推断图片中没有的内容。',
  '只输出 JSON，不要输出 markdown 代码块、解释或任何前后缀。'
].join('\n')

const ANSWER_USER_PROMPT = [
  '这是一张从试卷中裁剪出的参考答案图片。请严格按视觉行转录，输出：',
  '{"blocks":[',
  '  {"type":"line","runs":[{"type":"text","text":"解：对小球受力分析，如图所示。"}],"align":"left"},',
  '  {"type":"image","bbox":[0.18,0.42,0.42,0.24],"width":0.42,"align":"center"},',
  '  {"type":"line","runs":[{"type":"text","text":"由牛顿第二定律得 "},{"type":"math","latex":"F-mg=ma"}],"align":"left"}',
  ']}',
  '规则：',
  '1. 只转录答案本身，不要输出「答案：」「解析：」等标签，也不要解释。',
  '2. 同一句话因版面宽度折成两行时合并为一个 line；另起步骤、另起小问时才新建 line，并保留题号、小问标号与原文标点。',
  '3. 段落内的公式放在 runs 里，类型为 math；独立成行的公式用 type=math。',
  '4. 图形、受力图、坐标图、表格一律用 type=image：bbox 是相对整张裁剪图的归一化坐标 [x,y,w,h]，width 是图形相对裁剪图宽度（0~1），不要用文字描述图形。',
  '5. LaTeX 不要带 $、\\( \\)、\\[ \\] 定界符；化学方程式用 \\ce{}。',
  '6. 看不清的字符写成 □，不要猜测。',
  '7. 除选择题选项行外，全文不要输出空格字符（写成「第3步」「共12次」「5N」）；选项行保留选项文字本身的空格。'
].join('\n')

/** 识别参考答案：文字行 + 图片块（图片只保留坐标，渲染时从原图裁剪） */
export async function recognizeAnswerLayout(config: AiSettings, imageDataUrl: string): Promise<AnswerLayoutResult> {
  const messages: ChatMessage[] = [
    { role: 'system', content: ANSWER_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'text', text: ANSWER_USER_PROMPT },
        { type: 'image_url', image_url: { url: imageDataUrl } }
      ]
    }
  ]
  const model = (config.visionModel || '').trim() || config.model
  const raw = await chat(config, messages, {
    model,
    temperature: 0,
    maxTokens: 4096,
    timeoutMs: 90000
  })
  const parsed = parseLayoutResponse(raw, model, '答案')
  const built = toAnswerBlocks(parsed.blocks)
  if (!built.blocks.length) throw new Error('未识别到答案内容，请换一张更清晰的图片重试')
  return {
    blocks: built.blocks,
    text: answerBlocksToText(built.blocks),
    figureCount: built.figureCount,
    warnings: parsed.degraded ? [DEGRADED_HINT, ...built.warnings] : built.warnings
  }
}

function toAnswerBlocks(blocks: LayoutBlock[]): { blocks: AnswerBlock[]; figureCount: number; warnings: string[] } {
  const out: AnswerBlock[] = []
  const warnings: string[] = []
  let figureCount = 0
  for (const block of blocks) {
    if (block.type === 'image') {
      if (!block.bbox || block.bbox[2] <= 0 || block.bbox[3] <= 0) {
        warnings.push('有 1 张插图未给出有效位置，已跳过')
        continue
      }
      out.push({ type: 'image', bbox: block.bbox, width: block.width, align: block.align })
      figureCount += 1
      continue
    }
    const text =
      block.type === 'math'
        ? `$$${block.latex}$$`
        : block.runs
            .map((run) =>
              run.type === 'text' ? run.text : run.display ? `$$${run.latex}$$` : `$${run.latex}$`
            )
            .join('')
    const cleaned = normalizeTextBlock(out.length === 0 ? stripAnswerLabel(text) : text.replace(/\r/g, '')).trim()
    if (cleaned) out.push({ type: 'text', text: cleaned })
  }
  return { blocks: out, figureCount, warnings }
}

/** 去掉模型仍可能带上的「答案：」「解析：」前缀 */
function stripAnswerLabel(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/^(?:[【[]?\s*(?:参考答案|答案|解答|解析|答)\s*[】\]]?\s*[：:]\s*)+/, '')
    .trim()
}

/** 由块结构派生纯文本（用于导出、搜索与旧数据兜底），图片以 [图片] 占位 */
export function answerBlocksToText(blocks: AnswerBlock[]): string {
  return blocks
    .map((block) => (block.type === 'text' ? normalizeTextBlock(block.text) : '[图片]'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractJson(raw: string): unknown {
  const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    /* 继续尝试截取第一个完整对象 */
  }
  const start = cleaned.indexOf('{')
  if (start >= 0) {
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') inString = true
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          try {
            return JSON.parse(cleaned.slice(start, i + 1))
          } catch {
            break
          }
        }
      }
    }
  }
  throw new Error('识别结果不是有效 JSON，请重试或更换视觉模型')
}

function pickBlocks(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    for (const key of ['blocks', 'lines', 'elements', 'items', 'paragraphs', 'content']) {
      if (Array.isArray(obj[key])) return obj[key] as unknown[]
    }
    if (typeof obj.text === 'string') return [payload]
  }
  return []
}

function parseLayoutBlocks(raw: string): LayoutBlock[] {
  const payload = extractJson(raw)
  const blocks = pickBlocks(payload)
  const result: LayoutBlock[] = []
  for (const item of blocks) {
    const block = normalizeBlock(item)
    if (!block) continue
    if (block.type === 'paragraph') result.push(...splitParagraphLines(block))
    else result.push(block)
  }
  return result
}

/** 纯文本兜底时给用户的说明：能出内容，但没有图形坐标 */
const DEGRADED_HINT =
  '当前视觉模型没有按结构化 JSON 返回，已按纯文本逐行录入：文字与公式可用，但图形坐标缺失、插图已跳过。需要保留图形与独立公式块时，请把「视觉模型」换成指令型模型（如 Qwen2.5-VL-72B、Qwen3-VL、GLM-4.5V）'

export interface ParsedLayoutResponse {
  blocks: LayoutBlock[]
  /** true 表示模型没给 JSON，走了纯文本兜底 */
  degraded: boolean
}

/**
 * 解析模型回复：JSON 优先，纯文本兜底。
 *
 * 背景：DeepSeek-OCR 这类模型只会输出 Markdown（官方提示模板就是
 * 「Convert the document to markdown」），根本不会返回我们的 blocks 结构。
 * 与其整条链路失败，不如把它的 Markdown 按行拆成段落录入。
 *
 * 但「看起来像 JSON 却解析失败」的情况（多为输出被 max_tokens 截断）不走兜底，
 * 否则会把半截 JSON 当成正文写进题库。
 */
export function parseLayoutResponse(raw: string, model: string, kind: '题目' | '答案'): ParsedLayoutResponse {
  let parseError: Error | null = null
  let blocks: LayoutBlock[] = []
  try {
    blocks = parseLayoutBlocks(raw)
  } catch (error) {
    parseError = error instanceof Error ? error : new Error(String(error))
  }
  if (blocks.length) return { blocks, degraded: false }

  // 只在「压根不是 JSON」时兜底；截断的 JSON 要按错误处理，不能当正文
  const looksJson = /^[{[]/.test(raw.replace(/```(?:json)?/gi, '').trim())
  if (!looksJson) {
    const fallback = plainTextToBlocks(raw)
    if (fallback.length) return { blocks: fallback, degraded: true }
  }
  throw new Error(explainUnusableResponse(raw, model, kind, parseError))
}

/**
 * 把模型返回的 Markdown / 纯文本按行拆成段落块。
 * 只做「能读」这一件事：去掉代码围栏、OCR 的 grounding 标记、表格分隔行，
 * 单行 $$...$$ 转独立公式块，表格数据行用「 / 」连接单元格，其余每行一段。
 */
export function plainTextToBlocks(raw: string): LayoutBlock[] {
  const cleaned = raw
    .replace(/<\|det\|>[\s\S]*?<\|\/det\|>/g, '')
    .replace(/<\|[^|>]*\|>/g, '')
    .replace(/```[a-zA-Z]*\n?/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\r\n?/g, '\n')

  const blocks: LayoutBlock[] = []
  const lines = cleaned.split('\n')
  const mathStyle = styleOf({}, { align: 'center', gapBefore: 1 })
  for (let index = 0; index < lines.length; index += 1) {
    const source = lines[index]
    let line = source.trim()
    if (!line) continue
    // 多行块公式：单独成行的 $$ / \[ 作开标记，一直吃到对应结束行
    const fence = line === '$$' ? '$$' : line === '\\[' ? '\\]' : ''
    if (fence) {
      const collected: string[] = []
      let closed = false
      for (let j = index + 1; j < lines.length; j += 1) {
        if (lines[j].trim() === fence) {
          index = j
          closed = true
          break
        }
        collected.push(lines[j])
      }
      // 没闭合就当普通文本继续（跳过这个孤立的标记行）
      if (!closed) continue
      const latex = cleanLatex(collected.join('\n'))
      if (latex) blocks.push({ type: 'math', latex, display: true, ...mathStyle })
      continue
    }
    // markdown 表格分隔行（|---|:--:|）与水平线
    if (/^[|\s:-]+$/.test(line) && line.includes('-')) continue
    if (/^[-*_]{3,}$/.test(line)) continue
    line = line.replace(/^#{1,6}\s*/, '').replace(/^[-*+]\s+/, '')
    const display = line.match(/^\$\$(.+)\$\$$/) ?? line.match(/^\\\[(.+)\\\]$/)
    if (display) {
      const latex = cleanLatex(display[1])
      if (latex) blocks.push({ type: 'math', latex, display: true, ...mathStyle })
      continue
    }
    // 表格数据行：单元格用「 / 」分隔，避免整行黏成一串
    if (/^\|.*\|$/.test(line)) {
      line = line
        .slice(1, -1)
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(' / ')
    }
    const block = paragraphFromText(line, styleOf({}))
    if (!block) continue
    if (block.type !== 'paragraph') {
      blocks.push(block)
      continue
    }
    blocks.push(...splitParagraphLines(block))
  }
  return blocks
}

/** 连兜底都没内容时，按「收到的到底是什么」给出可执行的提示 */
function explainUnusableResponse(raw: string, model: string, kind: string, error: Error | null): string {
  const flat = raw.replace(/\s+/g, ' ').trim()
  const head = flat.slice(0, 60)
  // 截断优先判断：OCR 类模型根本不会输出 { 开头的 JSON，能走到这里说明是输出长度不够
  if (flat.startsWith('{') || flat.startsWith('[')) {
    return `${kind}识别返回的 JSON 不完整（开头「${head}」），多是被输出长度截断。可裁小区域、换更短的图，或换模型重试`
  }
  if (/ocr/i.test(model)) {
    return `视觉模型「${model}」是文档 OCR 模型，只输出 Markdown 纯文本，不会按本应用的 JSON 版式返回，所以${kind}无法结构化。请把「视觉模型」改成指令型模型（如 Qwen2.5-VL-72B、Qwen3-VL、GLM-4.5V）`
  }
  if (!flat) return `模型没有返回任何内容（${kind}）。请重试；若持续为空，确认该模型支持图片输入`
  return `${kind}识别没有拿到 JSON，模型返回的是普通文本（开头「${head}」），该模型可能不支持本应用的版式协议，请换用指令型视觉模型${error ? `；原始错误：${error.message}` : ''}`
}

function normalizeBlock(input: unknown): LayoutBlock | null {
  if (typeof input === 'string') return paragraphFromText(input, styleOf({}))
  if (!input || typeof input !== 'object') return null
  const obj = input as Record<string, any>
  const type = String(obj.type ?? '').toLowerCase()

  if (['image', 'figure', 'table', 'chart', 'diagram'].includes(type)) {
    return {
      type: 'image',
      bbox: parseBbox(obj.bbox ?? obj.box ?? obj.rect),
      width: normalizeWidth(obj.width),
      ...styleOf(obj, { align: 'center', gapBefore: 1 })
    }
  }
  if (['math', 'formula', 'latex', 'equation'].includes(type)) {
    const latex = cleanLatex(String(obj.latex ?? obj.value ?? obj.text ?? ''))
    if (!latex) return null
    return {
      type: 'math',
      latex,
      display: obj.display !== false,
      ...styleOf(obj, { align: 'center', gapBefore: 1 })
    }
  }

  const style = styleOf(obj)
  const runs = obj.runs ?? obj.spans ?? obj.inlines ?? obj.children
  if (Array.isArray(runs)) {
    const normalized = normalizeRuns(runs)
    if (normalized.length) return { type: 'paragraph', runs: normalized, ...style }
  }
  for (const key of ['text', 'content', 'value']) {
    if (typeof obj[key] === 'string' && obj[key].trim()) return paragraphFromText(obj[key], style)
  }
  return null
}

function normalizeRuns(input: unknown[]): LayoutRun[] {
  const out: LayoutRun[] = []
  for (const item of input) {
    if (typeof item === 'string') {
      pushText(out, item)
      continue
    }
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, any>
    const type = String(obj.type ?? '').toLowerCase()
    if (['math', 'formula', 'latex', 'equation'].includes(type)) {
      const latex = cleanLatex(String(obj.latex ?? obj.value ?? obj.text ?? ''))
      if (latex) out.push({ type: 'math', latex, display: obj.display === true })
      continue
    }
    if (typeof obj.text === 'string') pushText(out, obj.text)
  }
  return out
}

function normalizeAlign(value: unknown, fallback: LayoutAlign): LayoutAlign {
  const text = String(value ?? '').toLowerCase()
  return text === 'center' || text === 'right' || text === 'left' ? (text as LayoutAlign) : fallback
}

function normalizeSize(value: unknown, fallback: LayoutSize): LayoutSize {
  const text = String(value ?? '').toLowerCase()
  return text === 'large' || text === 'small' || text === 'normal' ? (text as LayoutSize) : fallback
}

function normalizeCount(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''))
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(3, Math.round(n)))
}

function normalizeWidth(value: unknown): number {
  let n = typeof value === 'number' ? value : parseFloat(String(value ?? ''))
  if (!Number.isFinite(n) || n <= 0) return 1
  if (n > 1.01 && n <= 100) n /= 100
  return Math.max(0.1, Math.min(1, n))
}

function styleOf(obj: Record<string, any>, defaults: Partial<LayoutStyle> = {}): LayoutStyle {
  return {
    align: normalizeAlign(obj.align, defaults.align ?? 'left'),
    indent: obj.indent === undefined ? defaults.indent ?? 0 : normalizeCount(obj.indent, defaults.indent ?? 0),
    size: normalizeSize(obj.size, defaults.size ?? 'normal'),
    gapBefore:
      obj.gapBefore === undefined ? defaults.gapBefore ?? 0 : normalizeCount(obj.gapBefore, defaults.gapBefore ?? 0)
  }
}

type ParagraphLayoutBlock = Extract<LayoutBlock, { type: 'paragraph' }>

/** 模型仍把多行合并成一段时的兜底：按换行拆成多个行块 */
function splitParagraphLines(block: ParagraphLayoutBlock): LayoutBlock[] {
  if (!block.runs.some((run) => run.type === 'text' && run.text.includes('\n'))) return [block]
  const lines: LayoutRun[][] = [[]]
  for (const run of block.runs) {
    if (run.type === 'text' && run.text.includes('\n')) {
      const parts = run.text.split('\n')
      parts.forEach((part, index) => {
        if (index > 0) lines.push([])
        if (part) lines[lines.length - 1].push({ type: 'text', text: part })
      })
    } else {
      lines[lines.length - 1].push(run)
    }
  }
  const nonEmpty = lines.filter((runs) => runs.length > 0)
  return nonEmpty.map((runs, index) => ({
    ...block,
    runs,
    gapBefore: index === 0 ? block.gapBefore : 0
  }))
}

function paragraphFromText(text: string, style: LayoutStyle): LayoutBlock | null {
  const runs = splitInlineMath(text)
  const hasContent = runs.some((run) => (run.type === 'math' ? run.latex.trim() : run.text.trim()))
  return hasContent ? { type: 'paragraph', runs, ...style } : null
}

function pushText(out: LayoutRun[], text: string) {
  for (const run of splitInlineMath(text)) {
    if (run.type === 'text') {
      if (!run.text) continue
      const last = out[out.length - 1]
      if (last && last.type === 'text') last.text += run.text
      else out.push(run)
    } else if (run.latex) {
      out.push(run)
    }
  }
}

function splitInlineMath(text: string): LayoutRun[] {
  if (!/[$]|\\\(|\\\[/.test(text)) return [{ type: 'text', text }]
  const runs: LayoutRun[] = []
  const pattern = /\$([^$\n]+)\$|\\\(([^]*?)\\\)|\\\[([^]*?)\\\]/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    if (match.index > lastIndex) runs.push({ type: 'text', text: text.slice(lastIndex, match.index) })
    const latex = cleanLatex(match[1] ?? match[2] ?? match[3] ?? '')
    if (latex) runs.push({ type: 'math', latex, display: !!match[3] })
    lastIndex = pattern.lastIndex
  }
  if (lastIndex < text.length) runs.push({ type: 'text', text: text.slice(lastIndex) })
  return runs
}

function cleanLatex(input: string): string {
  return input
    .trim()
    .replace(/^\$\$?|\$\$?$/g, '')
    .replace(/^\\\(|\\\)$/g, '')
    .replace(/^\\\[|\\\]$/g, '')
    .trim()
}

function parseBbox(input: unknown): [number, number, number, number] | null {
  let values: number[] | null = null
  if (Array.isArray(input)) {
    values = input.map((value) => Number(value))
  } else if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>
    values = [obj.x, obj.y, obj.w ?? obj.width, obj.h ?? obj.height].map((value) => Number(value))
  }
  if (!values || values.length < 4 || values.some((value) => !Number.isFinite(value))) return null

  let [x, y, w, h] = values
  // 兼容部分模型输出 [x1, y1, x2, y2]
  if (x + w > 1.02 && w <= 1.02 && h <= 1.02) {
    w -= x
    h -= y
  }
  if (w <= 0.01 || h <= 0.01) return null
  if (x < -0.02 || y < -0.02 || x + w > 1.02 || y + h > 1.02) return null

  const nx = Math.max(0, Math.min(1, x))
  const ny = Math.max(0, Math.min(1, y))
  const nw = Math.max(0.01, Math.min(1 - nx, w))
  const nh = Math.max(0.01, Math.min(1 - ny, h))
  return [nx, ny, nw, nh]
}

async function cropFigure(dataUrl: string, bbox: [number, number, number, number]): Promise<string> {
  const image = await loadImage(dataUrl)
  const sx = Math.max(0, Math.round(bbox[0] * image.naturalWidth))
  const sy = Math.max(0, Math.round(bbox[1] * image.naturalHeight))
  const sw = Math.max(8, Math.round(bbox[2] * image.naturalWidth))
  const sh = Math.max(8, Math.round(bbox[3] * image.naturalHeight))
  const scale = Math.min(1, 1400 / sw)
  const width = Math.max(1, Math.round(sw * scale))
  const height = Math.max(1, Math.round(sh * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height)
  return canvas.toDataURL('image/jpeg', 0.92)
}

function isValidLatex(latex: string, display: boolean): boolean {
  try {
    katex.renderToString(latex, { displayMode: display, throwOnError: true, strict: 'ignore', trust: false })
    return true
  } catch {
    return false
  }
}

async function buildContentDoc(
  blocks: LayoutBlock[],
  imageDataUrl: string
): Promise<{ doc: ContentDoc; warnings: string[]; mathCount: number; figureCount: number; unresolved: number }> {
  const content: ContentNode[] = []
  const warnings = new Set<string>()
  let mathCount = 0
  let figureCount = 0
  let unresolved = 0

  for (const block of blocks) {
    if (block.type === 'paragraph') {
      const runs: ContentNode[] = []
      for (const run of block.runs) {
        if (run.type === 'math') {
          if (!run.latex) continue
          mathCount++
          if (!isValidLatex(run.latex, false)) warnings.add(`公式语法可疑：${run.latex.slice(0, 48)}`)
          runs.push({ type: 'mathInline', attrs: { latex: run.latex } })
        } else if (run.text) {
          runs.push({ type: 'text', text: run.text })
        }
      }
      if (runs.length) {
        content.push({
          type: 'paragraph',
          attrs: {
            align: block.align,
            indent: block.indent,
            size: block.size,
            gapBefore: block.gapBefore
          },
          content: runs
        })
      }
      continue
    }

    if (block.type === 'math') {
      mathCount++
      if (!isValidLatex(block.latex, true)) warnings.add(`公式语法可疑：${block.latex.slice(0, 48)}`)
      content.push({
        type: 'mathBlock',
        attrs: {
          latex: block.latex,
          display: true,
          align: block.align,
          size: block.size,
          gapBefore: block.gapBefore
        }
      })
      continue
    }

    figureCount++
    let src = ''
    if (block.bbox) {
      try {
        src = await cropFigure(imageDataUrl, block.bbox)
      } catch {
        src = ''
      }
    }
    if (!src) {
      unresolved++
      warnings.add('图形区域未定位，已保留占位')
    }
    content.push({
      type: 'figure',
      attrs: {
        src,
        bbox: block.bbox,
        unresolved: !src,
        width: block.width,
        align: block.align,
        gapBefore: block.gapBefore
      }
    })
  }

  if (!content.length) throw new Error('识别结果为空')
  return { doc: { type: 'doc', content }, warnings: Array.from(warnings), mathCount, figureCount, unresolved }
}

/** 把结构化内容压平成纯文本，供搜索、AI 分析与旧导出使用 */
export function docToPlainText(doc: ContentDoc | undefined | null): string {
  if (!doc?.content) return ''
  const lines: string[] = []
  for (const node of doc.content) {
    if (node.type === 'paragraph') {
      let line = ''
      for (const child of node.content ?? []) {
        if (child.type === 'text') line += (child.text ?? '').replace(/\u2060/g, '')
        else if (child.type === 'mathInline') line += `$${child.attrs?.latex ?? ''}$`
      }
      if (line.trim()) lines.push(normalizeLineSpacing(line))
    } else if (node.type === 'mathBlock') {
      lines.push(`$${node.attrs?.latex ?? ''}$`)
    } else if (node.type === 'figure') {
      lines.push('[图片]')
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 判断题目文档是否包含可导出的有效内容（非空段落、公式或已裁剪图形） */
export function hasContentDoc(doc: ContentDoc | undefined | null): boolean {
  return (doc?.content ?? []).some((node) => {
    if (node.type === 'paragraph') {
      return (node.content ?? []).some(
        (child) => (child.type === 'text' && !!child.text?.trim()) || child.type === 'mathInline'
      )
    }
    if (node.type === 'mathBlock') return true
    if (node.type === 'figure') return !!node.attrs?.src
    return false
  })
}

export function summarizeContent(doc: ContentDoc | undefined | null): {
  paragraphs: number
  math: number
  figures: number
  unresolved: number
} {
  const result = { paragraphs: 0, math: 0, figures: 0, unresolved: 0 }
  for (const node of doc?.content ?? []) {
    if (node.type === 'paragraph') {
      const hasText = (node.content ?? []).some(
        (child) => (child.type === 'text' && child.text?.trim()) || child.type === 'mathInline'
      )
      if (hasText) result.paragraphs++
      result.math += (node.content ?? []).filter((child) => child.type === 'mathInline').length
    } else if (node.type === 'mathBlock') {
      result.math++
    } else if (node.type === 'figure') {
      result.figures++
      if (node.attrs?.unresolved) result.unresolved++
    }
  }
  return result
}
