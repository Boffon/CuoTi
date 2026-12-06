/**
 * 选择题选项标记的唯一判定口径。
 *
 * 视觉模型转录出来的选项前缀五花八门：
 *   `（A）` `(A)` `（ A ）` `A.` `A、` `A．` `A)` `A ）`
 * 以前这套规则散在三处（`isOptionLine` / `OPTION_MARK` / `STRUCTURAL`），
 * 三处宽严不一，于是出现「拆分时认得出、去空格时认不出」——
 * 认不出的行会被当成正文，空格被删光、相邻选项粘在一起。
 * 现在统一收在这里：只要 `matchOptionMarker` 认，三处就都认。
 */

/** 选项字母范围：单选四个，多选可能到 E/F，留到 H */
const LETTERS = 'A-Ha-h'
/** 选项前缀里允许出现的横向空白（含全角空格，不含换行） */
const H = ' \\t\\u00a0\\u3000'

/** 行首选项前缀：`（A）` 或 `A.` 两种形态，括号内、点号前允许空白 */
const MARK = new RegExp(`^(?:[（(][${H}]*[${LETTERS}][${H}]*[)）]|[${LETTERS}][${H}]*[.、．)）])`)

export interface OptionMarker {
  /** 统一成大写字母 */
  letter: string
  /** 标记本身的长度（含括号、点号与内部空白） */
  length: number
}

/** 判断一段文本是否以选项标记开头（调用方自行决定要不要先 trim） */
export function matchOptionMarker(text: string): OptionMarker | null {
  const matched = MARK.exec(text)
  if (!matched) return null
  const letter = /[A-Ha-h]/.exec(matched[0])
  if (!letter) return null
  return { letter: letter[0].toUpperCase(), length: matched[0].length }
}

/** 一行是不是选项（允许前导空白） */
export function isOptionStart(text: string): boolean {
  return matchOptionMarker((text ?? '').replace(/^[ \t\u00a0\u3000]+/, '')) !== null
}

/**
 * 扫描整段文本里所有选项起点，用于把挤在一行的多个选项拆开。
 *
 * 判定「前一个字符」：
 * - 西文字母之后默认不算（`f(A)`、`AB.` 里的 A/B 不是选项）；
 * - 但 `2 kg（B）` 这种「上一项的结尾是西文」很常见，所以给一个弱起点：
 *   仅当括号形态、且字母正好是上一个选项的下一个字母时才认（A → B → C…），
 *   这样 `f(A) 与 g(B)` 不会因为 A、B 恰好连续而被误判（首标记前面就是字母，直接拒绝）。
 * - 其余情况（行首、空白、标点、汉字、数字、公式占位符、右括号）都算。
 */
export function optionMarkerPositions(text: string): { index: number; letter: string; length: number }[] {
  const out: { index: number; letter: string; length: number }[] = []
  let previous = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (!/[（(A-Ha-h]/.test(ch)) continue
    const marker = matchOptionMarker(text.slice(i))
    if (!marker) continue
    const before = i > 0 ? text[i - 1] : ''
    const parenthesized = ch === '（' || ch === '('
    // `f(A)`：A 前面是左括号 → 这是函数参数，不是选项
    if (!parenthesized && (before === '(' || before === '（')) continue
    if (/[A-Za-z]/.test(before)) {
      const sequential = parenthesized && previous && marker.letter === String.fromCharCode(previous.charCodeAt(0) + 1)
      if (!sequential) continue
    }
    out.push({ index: i, letter: marker.letter, length: marker.length })
    previous = marker.letter
    i += marker.length - 1
  }
  return out
}

/**
 * 把选项前缀统一成 `（A）`，并去掉标记后多余的空格。
 *
 * 统一前缀是为了「选项独立对齐」：原始数据里 `A.`、`A、`、`（A）` 混用时，
 * 四个选项的左边缘会参差不齐；统一成等宽的全角括号后自然对齐。
 * 选项正文里的空格原样保留（那是内容，不是版面对齐）。
 */
export function canonicalOptionText(text: string): string {
  const trimmed = (text ?? '').replace(/^[ \t\u00a0\u3000]+/, '')
  const marker = matchOptionMarker(trimmed)
  if (!marker) return text ?? ''
  const rest = trimmed.slice(marker.length).replace(/^[ \t\u00a0\u3000]+/, '')
  return `（${marker.letter}）${rest}`
}

/** 规范化后的前缀，供测试与展示使用 */
export function optionPrefix(letter: string): string {
  return `（${letter.toUpperCase()}）`
}
