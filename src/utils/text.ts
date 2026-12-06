import { isOptionStart } from './option'

/** 中文与中文标点的范围（含全角标点、全角空格） */
const WIDE_CHAR = '\\u3000-\\u303f\\u3400-\\u9fff\\uff00-\\uffef'
/** 公式定界符前后允许出现的横向空白（不含换行，避免把两行粘成一行） */
const H_SPACE = ' \\t\\u00a0\\u3000'

/**
 * 去掉中文与公式之间的多余空白。
 *
 * 视觉模型转录时经常把版面间距写成空格（`已知 $f(x)$ 求`），
 * 渲染成 KaTeX 后这段空格会叠加成明显的空洞。中文排版的规范是
 * 公式与汉字、中文标点之间不留空格（西文单词之间才需要）。
 *
 * 只处理「中文/中文标点 ⇄ 定界符」这一种相邻关系：
 * - `Given $x$ is` 这类西文语境不受影响；
 * - 行内换行不会被吞掉（只用横向空白，不用 \s）。
 */
export function trimMathSpaces(text: string): string {
  if (!text) return ''
  let out = text
  const before = new RegExp(`([${WIDE_CHAR}])[${H_SPACE}]+(\\$\\$|\\\\\\(|\\\\\\[)`, 'g')
  const after = new RegExp(`(\\$\\$|\\\\\\)|\\\\\\])[${H_SPACE}]+([${WIDE_CHAR}])`, 'g')
  const beforeSingle = new RegExp(`([${WIDE_CHAR}])[${H_SPACE}]+(\\$)`, 'g')
  const afterSingle = new RegExp(`(\\$)[${H_SPACE}]+([${WIDE_CHAR}])`, 'g')
  out = out.replace(before, '$1$2')
  out = out.replace(after, '$1$2')
  out = out.replace(beforeSingle, '$1$2')
  out = out.replace(afterSingle, '$1$2')
  return out
}

/** 汉字范围（不含全角空格，避免把段首缩进当成分隔符去掉） */
const HAN_CHAR = '\\u3400-\\u4dbf\\u4e00-\\u9fff'
/** 数字与汉字之间只收紧半角空格与不换行空格；全角空格常用于缩进，保留 */
const NUM_SPACE = ' \\t\\u00a0'

/**
 * 去掉汉字与阿拉伯数字之间的多余空白（`第 1 题` → `第1题`）。
 *
 * 中文排版里数字与汉字之间不需要空格；模型转录时却常按版面写成
 * `共 12 名`、`第 3 组`，在整段正文里会显得松散、间距不统一。
 *
 * 只处理「汉字 ⇄ 数字」这一种相邻关系：
 * - `2 kg`、`10 m/s²` 这类「数字 + 西文单位」保持 SI 规范的空格；
 * - 公式、括号、选项对齐的空格都不在这里处理。
 */
export function trimNumberSpaces(text: string): string {
  if (!text) return ''
  const beforeNum = new RegExp(`([${HAN_CHAR}])[${NUM_SPACE}]+(\\d)`, 'g')
  const afterNum = new RegExp(`(\\d)[${NUM_SPACE}]+([${HAN_CHAR}])`, 'g')
  return text.replace(beforeNum, '$1$2').replace(afterNum, '$1$2')
}

/** 正文间距统一入口：先收紧公式两侧，再收紧数字与汉字之间 */
export function normalizeTextSpacing(text: string): string {
  return trimNumberSpaces(trimMathSpaces(text))
}

/**
 * 删除文本里的全部空格字符（半角空格、全角空格 U+3000、不换行空格 U+00A0）。
 *
 * 用于「识别生成的内容一律不留空格」：只删空格本身，不动标点、换行、制表符
 * 与字符顺序，也不做任何语序调整。
 *
 * 三个例外：
 * - LaTeX 控制空格 `\ `（反斜杠后紧跟空格）保留，否则公式语法会被破坏；
 * - 全角括号内的整段空白（`（  ）` 作答空位）保留一个全角空格，避免空位消失；
 * - 此前合并断行时插入的零宽连接符 U+2060 一并清掉（它本身就是排版辅助字符）。
 */
export function stripSpaces(text: string): string {
  if (!text) return ''
  const chars = [...text]
  let out = ''
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]
    if (ch === ' ' || ch === '\u3000' || ch === '\u00a0') {
      if (out.endsWith('\\')) {
        out += ch
        continue
      }
      // 括号里的整段空白是选择题的作答空位（`（  ）`），留一个全角空格，
      // 否则会变成「（）」——空位消失，题干读起来像漏字。
      if (out.endsWith('（')) {
        let j = i
        while (j < chars.length && (chars[j] === ' ' || chars[j] === '\u3000' || chars[j] === '\u00a0')) j += 1
        if (chars[j] === '）') {
          out += '\u3000'
          i = j - 1
          continue
        }
      }
      continue
    }
    if (ch === '\u2060') continue
    out += ch
  }
  return out
}

/** 选项行判定统一走 option.ts：括号内空格、A、A）等形态都认 */
export function isOptionLine(text: string): boolean {
  return isOptionStart(text)
}

/** 去掉一行首尾的横向空白（选项行内部空格保留） */
export function trimLineEdges(text: string): string {
  return text.replace(/^[ \t\u3000\u00a0]+/, '').replace(/[ \t\u3000\u00a0]+$/, '')
}

/**
 * 按行去空格，但**选项行整行保留内部空格**。
 *
 * 选择题的选项靠空格区分不同选项与间隔，全删会把「（A）甲（B）乙」粘成一团；
 * 这里只清普通正文行，选项行仅去掉首尾空白。
 */
export function stripSpacesKeepingOptions(text: string): string {
  if (!text) return ''
  return text
    .split('\n')
    .map((line) => (isOptionLine(line) ? trimLineEdges(line) : stripSpaces(line)))
    .join('\n')
}

/**
 * 单行的统一处理：
 * - 选项行只清首尾，内部空格原样保留（选择题选项靠空格区分）；
 * - 其他行先收紧公式/数字间距，再删除全部空格。
 */
export function normalizeLineSpacing(line: string): string {
  if (isOptionLine(line)) return trimLineEdges(line)
  return stripSpaces(normalizeTextSpacing(line))
}

/** 多行文本逐行处理，保留原有换行 */
export function normalizeTextBlock(text: string): string {
  if (!text) return ''
  return text.split('\n').map(normalizeLineSpacing).join('\n')
}

/** 统一分点编号：把 1）/(1/1、/1. 等写成完整的（1），避免出现只有一半括号 */
export function normalizeNumberedList(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(/^(\s*)[（(]\s*(\d{1,2})\s*[）)．.、:：]?/, '$1（$2）')
        .replace(/^(\s*)(\d{1,2})\s*[）)]/, '$1（$2）')
        .replace(/^(\s*)(\d{1,2})[、．]\s*/, '$1（$2）')
        .replace(/^(\s*)(\d{1,2})\.(?!\d)\s*/, '$1（$2）')
    )
    .join('\n')
}
