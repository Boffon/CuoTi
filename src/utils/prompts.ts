import type { AiPromptKey, AiPrompts } from '../types'

export interface PromptItemMeta {
  key: AiPromptKey
  label: string
  category: '识图转录' | '题目辅助' | '学情分析'
  desc: string
  caution?: string
  defaultPrompt: string
}

export const DEFAULT_PROMPTS: Record<AiPromptKey, string> = {
  questionLayout: [
    '你是一名试卷排版转录员。唯一任务是把图片中的题目逐行原样转录成结构化 JSON。',
    '禁止解答、改写、纠错、翻译、补充或推断图片中没有的内容。',
    '只输出 JSON，不要输出 markdown 代码块、解释或任何前后缀。',
    '',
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
  ].join('\n'),

  answerLayout: [
    '你是一名试卷参考答案排版转录员。唯一任务是把图片中的答案逐行原样转录成结构化 JSON。',
    '禁止解答、改写、纠错、补充或推断图片中没有的内容。',
    '只输出 JSON，不要输出 markdown 代码块、解释或任何前后缀。',
    '',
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
  ].join('\n'),

  recommendKnowledge:
    '你是一位中小学教研专家。请依据题目内容推荐 2-4 个最贴切的知识点。优先使用候选知识点列表中的名称；若确实没有合适的，可补充简洁的新知识点名称（不超过 10 个字）。只返回 JSON 数组，例如 ["牛顿第二定律","受力分析"]，不要任何解释。',

  analyzeQuestion: [
    '你是一位中小学教研专家。请用简洁中文分析这道题，分三点作答：',
    '（1）考查的核心知识点；',
    '（2）涉及的情境/物理模型或应用场景；',
    '（3）解题的关键思路。',
    '编号必须写成完整的全角括号「（1）（2）（3）」，左右括号都要有，不要写成 1）或 (1 这种缺一半括号的形式，也不要用其他编号样式。',
    '数学公式用 LaTeX：行内用 $...$ 包裹，不要写裸命令。',
    '总字数控制在 250 字以内，不要复述题目原文。'
  ].join('\n'),

  statsReport: [
    '你是一位经验丰富的一对一辅导老师兼教研员，擅长把学情数据讲给家长听。',
    '请根据用户给出的学情数据，写一份中文分析报告。',
    '硬性要求：',
    '1. 只使用数据中出现的信息，不要编造分数、排名、题型、时间等任何未提供的细节；',
    '2. 引用的数字必须与数据一致，不要自行四舍五入成不同结论；',
    '3. 语言通俗，少用术语；每条要点一句话说清「什么现象 → 可能为什么 → 怎么办」；',
    '4. 不要输出表格、代码块、HTML，不要写开场寒暄和结尾客套；',
    '5. 严格使用下面给定的五个 Markdown 二级标题，按顺序输出，不得增删、改名、合并或省略；某一节没有数据时也要保留该节并写明「暂无数据」与可执行建议；',
    '6. 分析要覆盖整体数据、近 8 周趋势、错因分布、知识点掌握、重点攻坚与题目样本，不能只挑部分内容泛泛而谈；',
    '7. 只输出最终报告正文，不要输出思考过程、推理步骤、分析计划、自我检查或草稿。'
  ].join('\n'),

  checkinAnalysis: [
    '你是一位经验丰富的一对一学科辅导老师，请根据本次错题重做卷的掌握情况登记与教师评语，生成一份简明、有针对性的中文学情点评。',
    '硬性要求：',
    '1. 严格基于给出的数据与教师评语，不要编造未提及的分数或细节；',
    '2. 语言通俗直接、有温度，方便老师直接发给家长沟通或用于下节课备课；',
    '3. 不要输出表格、代码块、HTML，不要写开场寒暄和结尾客套；',
    '4. 严格按顺序使用以下四个 Markdown 二级标题，不得增删、改名、合并或省略；某一节没有数据时也要保留该节并写明「暂无数据」与建议：',
    '## 一、本次巩固情况',
    '## 二、主要薄弱点与错因',
    '## 三、结合评语的针对性诊断',
    '## 四、下节课巩固建议',
    '5. 分析要覆盖本次掌握汇总、逐题结果、错因、知识点与教师评语，不能遗漏关键信息；',
    '6. 只输出最终点评正文，不要输出思考过程、推理步骤、分析计划、自我检查或草稿。'
  ].join('\n')
}

export const PROMPT_ITEMS: PromptItemMeta[] = [
  {
    key: 'checkinAnalysis',
    label: '重做单 AI 分析',
    category: '学情分析',
    desc: '在「导出与登记 → 重做单登记」录入掌握情况并填写教师评语后，生成本次巩固点评。',
    defaultPrompt: DEFAULT_PROMPTS.checkinAnalysis
  },
  {
    key: 'statsReport',
    label: '学情统计 AI 报告',
    category: '学情分析',
    desc: '在「统计」页点击「AI 分析」时，把时间范围内的错题分布整理成家长可读的阶段报告。',
    defaultPrompt: DEFAULT_PROMPTS.statsReport
  },
  {
    key: 'analyzeQuestion',
    label: '题目理解（思路解析）',
    category: '题目辅助',
    desc: '在错题本右侧面板或批量识别时，自动生成题目的核心考点与解题思路。',
    defaultPrompt: DEFAULT_PROMPTS.analyzeQuestion
  },
  {
    key: 'recommendKnowledge',
    label: '知识点推荐',
    category: '题目辅助',
    desc: '根据题干内容自动推荐最贴切的知识点标签。',
    caution: '建议保留「只返回 JSON 数组」的要求，以便程序自动解析成标签。',
    defaultPrompt: DEFAULT_PROMPTS.recommendKnowledge
  },
  {
    key: 'questionLayout',
    label: '题目结构化识别',
    category: '识图转录',
    desc: '用视觉模型把题目截图转为可编辑的文字、LaTeX 公式和插图块。',
    caution: '请保留 JSON 输出结构（blocks / runs / type）说明，否则会影响排版解析。',
    defaultPrompt: DEFAULT_PROMPTS.questionLayout
  },
  {
    key: 'answerLayout',
    label: '参考答案识别',
    category: '识图转录',
    desc: '用视觉模型把答案截图转录为文字公式与配图块。',
    caution: '请保留 JSON 输出结构（blocks / runs / type）说明，否则会影响答案排版。',
    defaultPrompt: DEFAULT_PROMPTS.answerLayout
  }
]

let activePrompts: AiPrompts = {}

/** 由 store 在初始化与保存设置时同步当前自定义提示词 */
export function setActivePrompts(prompts: AiPrompts | undefined): void {
  activePrompts = prompts ? { ...prompts } : {}
}

/** 获取某个 AI 功能的生效提示词（自定义非空优先，否则回退默认） */
export function getPrompt(key: AiPromptKey, overrides?: AiPrompts): string {
  const custom = (overrides?.[key] ?? activePrompts[key] ?? '').trim()
  return custom || DEFAULT_PROMPTS[key]
}

/** 判断某个提示词是否已被自定义 */
export function isPromptCustomized(key: AiPromptKey, prompts?: AiPrompts): boolean {
  const value = (prompts?.[key] ?? '').trim()
  return !!value && value !== DEFAULT_PROMPTS[key].trim()
}
