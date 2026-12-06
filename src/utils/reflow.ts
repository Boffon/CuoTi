import type { ContentDoc, ContentNode } from '../types'
import { canonicalOptionText, isOptionStart, matchOptionMarker, optionMarkerPositions } from './option'
import { isOptionLine, stripSpaces, trimMathSpaces, trimNumberSpaces } from './text'

const WORD_JOINER = '\u2060'
const TERMINAL = /[。！？；：]$/
/** 非选项的结构性行：编号、注解、答案等；选项判定交给 option.ts */
const STRUCTURAL =
  /^(?:[(（]\d+[)）]|\d+[.、]|[①-⑩]|第\s*\d+|注[：:]|解析[：:]|答案[：:]|解[：:])/

/** 中文与中文标点：只有这类字符旁边才允许去掉公式两侧的空白 */
const WIDE_CHAR = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/
/** 横向空白（不含换行） */
const H_SPACE = /[ \t\u00a0\u3000]/
const H_SPACE_HEAD = /^[ \t\u00a0\u3000]+/
const H_SPACE_TAIL = /[ \t\u00a0\u3000]+$/

function plainOf(node: ContentNode): string {
  return (node.content ?? [])
    .map((child) => (child.type === 'text' ? child.text ?? '' : child.type === 'mathInline' ? ' ' : ''))
    .join('')
}

function canMerge(prev: ContentNode, next: ContentNode): boolean {
  if (prev.type !== 'paragraph' || next.type !== 'paragraph') return false
  if (!prev.content?.length || !next.content?.length) return false

  const gap = Number(next.attrs?.gapBefore ?? 0)
  if (Number.isFinite(gap) && gap > 0) return false
  if (String(prev.attrs?.align ?? 'left') !== String(next.attrs?.align ?? 'left')) return false
  if (String(prev.attrs?.size ?? 'normal') !== String(next.attrs?.size ?? 'normal')) return false

  // 行尾是公式时也算「话没说完」，允许与下一行拼接；表格线、图片等原子块不参与
  const last = prev.content[prev.content.length - 1]
  const first = next.content[0]
  if (!last || (last.type !== 'text' && last.type !== 'mathInline')) return false
  if (!first || (first.type !== 'text' && first.type !== 'mathInline')) return false

  const prevPlain = plainOf(prev).trimEnd()
  if (!prevPlain) return false
  if (last.type === 'text') {
    if (TERMINAL.test(prevPlain)) return false
    // 选项行、编号行往往很短，不参与续行合并
    if (prevPlain.length < 16) return false
  }

  const nextPlain = plainOf(next).trimStart()
  if (!nextPlain) return false
  // 选项一律另起一段：不论前缀写成（A）、A. 还是 A ），都不与上一行合并
  if (isOptionStart(nextPlain)) return false
  if (STRUCTURAL.test(nextPlain)) return false

  return true
}

function mergeParagraphs(prev: ContentNode, next: ContentNode): ContentNode {
  const prevContent = [...(prev.content ?? [])]
  const nextContent = [...(next.content ?? [])]

  const last = prevContent[prevContent.length - 1]
  if (last?.type === 'text') {
    prevContent[prevContent.length - 1] = { ...last, text: (last.text ?? '').replace(/\s+$/, '') }
  }
  const first = nextContent[0]
  if (first?.type === 'text') {
    nextContent[0] = { ...first, text: (first.text ?? '').replace(/^\s+/, '') }
  }

  const lastText = last?.type === 'text' ? (last.text ?? '').replace(/\s+$/, '') : ''
  const firstText = first?.type === 'text' ? (first.text ?? '').replace(/^\s+/, '') : ''
  let separator = ''
  if (lastText && firstText) {
    const hanEnd = /[\u3400-\u4dbf\u4e00-\u9fff]$/.test(lastText)
    const hanStart = /^[\u3400-\u4dbf\u4e00-\u9fff]/.test(firstText)
    const digitEnd = /\d$/.test(lastText)
    const digitStart = /^\d/.test(firstText)
    const latinEnd = /[A-Za-z]$/.test(lastText)
    const latinStart = /^[A-Za-z]/.test(firstText)
    if (hanEnd && hanStart) separator = WORD_JOINER
    else if (latinEnd && latinStart) separator = ' '
    // 汉字与数字直接相连（`共` + `12名` → `共12名`），不加空格
    else if ((hanEnd && digitStart) || (digitEnd && hanStart)) separator = ''
    // 汉字与西文单词之间保留一个空格，避免粘连
    else if ((hanEnd && latinStart) || (latinEnd && hanStart)) separator = ' '
  }

  const mergedContent = [
    ...prevContent.filter((node) => !(node.type === 'text' && !node.text)),
    ...(separator ? [{ type: 'text', text: separator }] : []),
    ...nextContent.filter((node) => !(node.type === 'text' && !node.text))
  ]

  return { ...prev, attrs: { ...(prev.attrs ?? {}) }, content: mergedContent }
}

/** 将同一段落的续行合并，避免源行末断词；只改换行，不改文字和公式 */
export function mergeContinuationLines(doc: ContentDoc): { doc: ContentDoc; changed: boolean } {
  const nodes = doc.content ?? []
  const out: ContentNode[] = []
  let changed = false

  for (const node of nodes) {
    const prev = out[out.length - 1]
    if (prev && canMerge(prev, node)) {
      out[out.length - 1] = mergeParagraphs(prev, node)
      changed = true
    } else {
      out.push(node)
    }
  }

  return changed ? { doc: { ...doc, content: out }, changed: true } : { doc, changed: false }
}

/**
 * 收紧公式两侧的空白。
 *
 * 识别结果里 `已知 $f(x)$ 求` 这种写法，KaTeX 渲染后空格会变成肉眼可见的空洞；
 * 中文排版要求公式紧贴汉字与中文标点。这里只处理「文字节点紧邻行内公式」的情形，
 * 西文语境（`Given $x$ is`）保持原样。
 */
export function normalizeMathSpacing(doc: ContentDoc): { doc: ContentDoc; changed: boolean } {
  let changed = false

  const content = (doc.content ?? []).map((node) => {
    if (node.type !== 'paragraph' || !node.content?.length) return node
    // 选项行：只收紧「中文 ⇄ 公式」之间的空白，选项正文里的空格一律保留。
    // （以前的实现整段跳过，选项里的公式两侧会留下版面空白；整段去空格又会把选项粘死。）
    if (isOptionLine(plainOf(node).trimStart())) {
      let localChanged = false
      const kept: ContentNode[] = []
      for (const child of node.content) {
        if (child.type !== 'text') {
          kept.push(child)
          continue
        }
        const text = trimMathSpaces(child.text ?? '')
        if (text !== (child.text ?? '')) localChanged = true
        if (text) kept.push({ ...child, text })
        else localChanged = true
      }
      if (localChanged) changed = true
      return localChanged ? { ...node, content: kept } : node
    }

    const prepared: ContentNode[] = []
    for (const child of node.content) {
      if (child.type !== 'text') {
        prepared.push(child)
        continue
      }
      let text = child.text ?? ''
      // 段首缩进交给 indent 属性，避免「属性缩进 + 全角空格」叠加成两倍
      if (!prepared.length && Number(node.attrs?.indent ?? 0) > 0) {
        const trimmed = text.replace(H_SPACE_HEAD, '')
        if (trimmed !== text) changed = true
        text = trimmed
      }
      prepared.push({ ...child, text })
    }

    const tightened: ContentNode[] = []
    for (let i = 0; i < prepared.length; i += 1) {
      const child = prepared[i]
      if (child.type !== 'text') {
        tightened.push(child)
        continue
      }
      let text = child.text ?? ''
      const prev = prepared[i - 1]
      const next = prepared[i + 1]

      // 只有空白的文本节点没有任何排版意义，直接丢弃
      if (!text.replace(/[ \t\u00a0\u3000]/g, '')) {
        changed = true
        continue
      }

      if (prev?.type === 'mathInline') {
        // 空白在开头，要先跳过空白再看首个实际字符是不是中文
        const stripped = text.replace(H_SPACE_HEAD, '')
        if (stripped !== text && (!stripped || WIDE_CHAR.test(stripped.slice(0, 1)))) {
          changed = true
          text = stripped
        }
      }
      if (next?.type === 'mathInline' && H_SPACE.test(text.slice(-1))) {
        // 行末是空白且下一节点是公式：只有紧邻中文时才收紧，西文保留词间空格
        const head = text.replace(H_SPACE_TAIL, '')
        if (WIDE_CHAR.test(head.slice(-1))) {
          if (head !== text) changed = true
          text = head
        }
      }

      // 汉字与数字之间不留空格（`第 3 题` → `第3题`，`共 12 名` → `共12名`）
      const numTight = trimNumberSpaces(text)
      if (numTight !== text) {
        changed = true
        text = numTight
      }

      if (text) tightened.push({ ...child, text })
      else changed = true
    }

    // 相邻文本节点合并，减少编辑器里的零碎节点
    const merged: ContentNode[] = []
    for (const child of tightened) {
      const prev = merged[merged.length - 1]
      if (child.type === 'text' && prev?.type === 'text') {
        merged[merged.length - 1] = { ...prev, text: `${prev.text ?? ''}${child.text ?? ''}` }
        changed = true
        continue
      }
      merged.push(child)
    }

    if (!merged.length) {
      changed = true
      return null
    }
    return { ...node, content: merged }
  })

  const filtered = content.filter((node): node is ContentNode => node !== null)
  return changed ? { doc: { ...doc, content: filtered }, changed: true } : { doc, changed: false }
}

/** 公式节点在「扁平字符串」里的占位符，保证字符索引与节点索引一一对应 */
const MATH_SLOT = '\u0000'

interface Atom {
  /** 普通字符；公式节点为 null */
  char: string | null
  node?: ContentNode
}

/**
 * 把段落摊平成「字符 + 公式节点」的序列。
 * 含图形/表格等原子块时返回 null（不参与拆分，避免丢节点）。
 */
function flattenParagraph(node: ContentNode): { plain: string; atoms: Atom[] } | null {
  const atoms: Atom[] = []
  let plain = ''
  for (const child of node.content ?? []) {
    if (child.type === 'text') {
      for (const ch of child.text ?? '') {
        atoms.push({ char: ch })
        plain += ch
      }
      continue
    }
    if (child.type === 'mathInline') {
      atoms.push({ char: null, node: child })
      plain += MATH_SLOT
      continue
    }
    return null
  }
  return { plain, atoms }
}

/** 按字符区间重建节点：连续字符合成文本节点，公式原样放回 */
function sliceAtoms(atoms: Atom[], start: number, end: number): ContentNode[] {
  const nodes: ContentNode[] = []
  let buffer = ''
  const flush = () => {
    if (!buffer) return
    nodes.push({ type: 'text', text: buffer })
    buffer = ''
  }
  for (let i = start; i < end; i += 1) {
    const atom = atoms[i]
    if (atom.char !== null) buffer += atom.char
    else {
      flush()
      if (atom.node) nodes.push(atom.node)
    }
  }
  flush()
  return trimNodeEdges(nodes)
}

/** 只清首尾空白，保留中间的空格（选项内容靠空格区分） */
function trimNodeEdges(nodes: ContentNode[]): ContentNode[] {
  if (!nodes.length) return nodes
  const out = [...nodes]
  const first = out[0]
  if (first.type === 'text') out[0] = { ...first, text: (first.text ?? '').replace(/^[ \t\u00a0\u3000]+/, '') }
  const last = out[out.length - 1]
  if (last.type === 'text') {
    out[out.length - 1] = { ...last, text: (last.text ?? '').replace(/[ \t\u00a0\u3000]+$/, '') }
  }
  return out.filter((child) => !(child.type === 'text' && !child.text))
}

/**
 * 同一段落里挤了多个选项（`（A）1    （B）2`、`1（B）2（C）3`、`（A）$x=1$（B）$x=2$`）时，
 * 拆成独立段落：题干留第一段、每个选项独占一段，选项内部的空格原样保留。
 *
 * 支持含行内公式的段落（数学选择题几乎都是这种），按字符索引切片、公式节点跟着所在片段走，
 * 不会丢公式。含图片/表格的段落仍然跳过。
 */
export function splitOptionParagraphs(doc: ContentDoc): { doc: ContentDoc; changed: boolean } {
  let changed = false
  const out: ContentNode[] = []

  for (const node of doc.content ?? []) {
    if (node.type !== 'paragraph' || !node.content?.length) {
      out.push(node)
      continue
    }
    const flat = flattenParagraph(node)
    if (!flat) {
      out.push(node)
      continue
    }
    const marks = optionMarkerPositions(flat.plain)
    // 至少两个不同字母才算「一行挤了多个选项」，避免把正文里的个别标号当选项
    const letters = new Set(marks.map((mark) => mark.letter))
    if (marks.length < 2 || letters.size < 2) {
      out.push(node)
      continue
    }
    // 题干里引用选项（「由（A）可知（B）也成立」）也会命中两个标记：
    // 只有当行首就是选项（前面没有正文），或标记达到 3 个以上（题干+选项挤一行），
    // 或题干以作答空括号结尾（「正确的是（  ）A…B…」）时，才拆。
    const headText = flat.plain.slice(0, marks[0].index)
    const startsWithOption = !headText.trim()
    const headEndsWithBlank = /[（(][ \t\u00a0\u3000]*[)）][ \t\u00a0\u3000]*$/.test(headText)
    if (!startsWithOption && marks.length < 3 && !headEndsWithBlank) {
      out.push(node)
      continue
    }

    changed = true
    const head = sliceAtoms(flat.atoms, 0, marks[0].index)
    if (head.length) out.push({ ...node, content: head })

    for (let i = 0; i < marks.length; i += 1) {
      const start = marks[i].index
      const end = i + 1 < marks.length ? marks[i + 1].index : flat.plain.length
      const piece = sliceAtoms(flat.atoms, start, end)
      if (!piece.length) continue
      out.push({
        ...node,
        // 选项统一左对齐、段前不留空行，四行左边缘才会齐
        attrs: { ...(node.attrs ?? {}), align: 'left', gapBefore: 0 },
        content: piece
      })
    }
  }

  return changed ? { doc: { ...doc, content: out }, changed: true } : { doc, changed: false }
}

/**
 * 选项前缀统一成 `（A）`：`A.`、`A、`、`A）`、`（ A ）` 全部归一到等宽全角括号。
 *
 * 这一步决定「选项是否对齐」——原始前缀宽窄不一，左边缘会参差；
 * 统一后四个选项的字母框宽度一致，再接正文。标记后的多余空格也一并清掉。
 */
export function normalizeOptionPrefixes(doc: ContentDoc): { doc: ContentDoc; changed: boolean } {
  let changed = false
  const content = (doc.content ?? []).map((node) => {
    if (node.type !== 'paragraph' || !node.content?.length) return node
    // 前缀可能被拆在几个纯空白/文本节点里（`"  "` + `"A. 甲"`），先合并再判断
    const firstText = node.content.findIndex((child) => child.type === 'text' && (child.text ?? '').trim())
    if (firstText < 0) return node
    const head = node.content.slice(0, firstText + 1)
    if (head.some((child) => child.type !== 'text')) return node
    const joined = head.map((child) => child.text ?? '').join('')
    if (!matchOptionMarker(joined.replace(/^[ \t\u00a0\u3000]+/, ''))) return node
    const text = canonicalOptionText(joined)
    if (text === joined && head.length === 1) return node
    changed = true
    return { ...node, content: [{ type: 'text', text }, ...node.content.slice(firstText + 1)] }
  })
  return changed ? { doc: { ...doc, content }, changed: true } : { doc, changed: false }
}

/**
 * 删除文档里所有文本节点的空格字符（半角/全角/不换行），
 * 只保留原字符、标点与段落结构；空格删完变成空的文本节点直接移除。
 */
export function stripDocSpaces(doc: ContentDoc): { doc: ContentDoc; changed: boolean } {
  let changed = false

  const content = (doc.content ?? []).map((node) => {
    if (node.type !== 'paragraph' || !node.content?.length) return node

    // 选项行靠空格区分选项，整段跳过去空格，只清整段首尾
    // （不能逐个文本节点清边，否则公式/分段前后的空格会被吃掉）
    if (isOptionLine(plainOf(node).trimStart())) {
      const before = node.content
        .map((child) => (child.type === 'text' ? child.text ?? '' : '\u0001'))
        .join('\u0002')
      const kept = trimNodeEdges(node.content)
      const after = kept.map((child) => (child.type === 'text' ? child.text ?? '' : '\u0001')).join('\u0002')
      if (before !== after) changed = true
      if (!kept.length) return null
      return { ...node, content: kept }
    }

    const kept: ContentNode[] = []
    for (const child of node.content) {
      if (child.type !== 'text') {
        kept.push(child)
        continue
      }
      const text = stripSpaces(child.text ?? '')
      if (text !== (child.text ?? '')) changed = true
      if (!text) continue

      const prev = kept[kept.length - 1]
      if (prev?.type === 'text') {
        kept[kept.length - 1] = { ...prev, text: `${prev.text ?? ''}${text}` }
        changed = true
        continue
      }
      kept.push({ ...child, text })
    }

    if (!kept.length) {
      changed = true
      return null
    }
    return { ...node, content: kept }
  })

  const filtered = content.filter((node): node is ContentNode => node !== null)
  return changed ? { doc: { ...doc, content: filtered }, changed: true } : { doc, changed: false }
}

/**
 * 识别结果落库前的统一整理：
 *   拆选项（题干/每个选项各一段）→ 前缀归一成（A）→ 收紧公式间距 →
 *   删正文空格（选项行豁免）→ 合并断行 → 再删一次。
 *
 * 顺序有讲究：
 * - 拆分必须早于去空格，否则「1（B）2」这类粘连失去分界；
 * - 前缀归一必须早于去空格，否则 `A ）` 认不出是选项，空格会被删掉；
 * - 合并续行时要按「下一行是选项」拦住，避免把选项并回题干。
 */
export function normalizeRecognizedDoc(doc: ContentDoc): { doc: ContentDoc; changed: boolean } {
  const options = splitOptionParagraphs(doc)
  const prefixes = normalizeOptionPrefixes(options.doc)
  const spacing = normalizeMathSpacing(prefixes.doc)
  const stripped = stripDocSpaces(spacing.doc)
  const merged = mergeContinuationLines(stripped.doc)
  const final = stripDocSpaces(merged.doc)
  return {
    doc: final.doc,
    changed: options.changed || prefixes.changed || spacing.changed || stripped.changed || merged.changed || final.changed
  }
}
