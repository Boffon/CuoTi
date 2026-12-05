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
