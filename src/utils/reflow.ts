import type { ContentDoc, ContentNode } from '../types'

const WORD_JOINER = '\u2060'
const TERMINAL = /[。！？；：]$/
const STRUCTURAL =
  /^(?:[(（]?[A-Da-d][)）.、]|[(（]\d+[)）]|\d+[.、]|[①-⑩]|第\s*\d+|注[：:]|解析[：:]|答案[：:]|解[：:])/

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
    const cjkEnd = /[\u4e00-\u9fff]$/.test(lastText)
    const cjkStart = /^[\u4e00-\u9fff]/.test(firstText)
    const asciiEnd = /[A-Za-z0-9]$/.test(lastText)
    const asciiStart = /^[A-Za-z0-9]/.test(firstText)
    if (cjkEnd && cjkStart) separator = WORD_JOINER
    else if ((asciiEnd && asciiStart) || (cjkEnd && asciiStart) || (asciiEnd && cjkStart)) separator = ' '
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

/**
 * 识别结果落库前的统一整理：先收紧公式间距，再合并断行。
 * 顺序不能反 —— 合并依赖干净的段落边界。
 */
export function normalizeRecognizedDoc(doc: ContentDoc): { doc: ContentDoc; changed: boolean } {
  const spacing = normalizeMathSpacing(doc)
  const merged = mergeContinuationLines(spacing.doc)
  return {
    doc: merged.doc,
    changed: spacing.changed || merged.changed
  }
}
