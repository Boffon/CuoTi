/** 试卷原始文件的载体类型；旧数据缺省视为 pdf */
export type PaperSourceType = 'pdf' | 'docx'

/** 试卷类型：一对一场景下，作业与考试口径不同，统计要分开看 */
export type PaperKind = 'homework' | 'weekly' | 'monthly' | 'midterm' | 'final' | 'practice' | 'other'

export const PAPER_KINDS: { key: PaperKind; label: string }[] = [
  { key: 'homework', label: '课后作业' },
  { key: 'weekly', label: '周测' },
  { key: 'monthly', label: '月考' },
  { key: 'midterm', label: '期中' },
  { key: 'final', label: '期末' },
  { key: 'practice', label: '自主练习' },
  { key: 'other', label: '其他' }
]

export function paperKindLabel(kind: PaperKind | undefined): string {
  return PAPER_KINDS.find((item) => item.key === kind)?.label ?? '其他'
}

/** 学员（一对一场景：一名学员 = 一个错题本） */
export interface Student {
  id: number
  /** 跨设备同步身份键；首次同步时生成并固化，之后不再变化 */
  uid?: string
  name: string
  grade: string
  school?: string
  /** 报读/关注科目，用于筛选默认值 */
  subjects: string[]
  /** 家长称呼，如「王女士」 */
  guardian?: string
  contact?: string
  note?: string
  /** 归档后不在默认列表出现，历史错题仍可查 */
  archived: boolean
  created_at: string
}

export interface Paper {
  id: number
  /** 跨设备同步身份键；首次同步时生成并固化，之后不再变化 */
  uid?: string
  /** 弱引用：学员删除后置空，试卷内的题目仍有快照 */
  student_id: number | null
  /** 冗余的学员姓名快照 */
  student_name: string
  title: string
  kind: PaperKind
  subject: string
  grade: string
  /** 考试/作业日期 YYYY-MM-DD */
  exam_date: string
  /** 得分与满分，可空 */
  score?: number
  full_score?: number
  page_count: number
  source_name?: string
  source_type?: PaperSourceType
  note?: string
  created_at: string
}

/** 归一化坐标：0~1，原点在页面左上角 */
export interface Region {
  page: number
  x: number
  y: number
  w: number
  h: number
}

/** TipTap / ProseMirror 文档节点（结构松散，便于兼容不同版本） */
export interface ContentNode {
  type: string
  text?: string
  attrs?: Record<string, any>
  content?: ContentNode[]
  marks?: Array<{ type: string; attrs?: Record<string, any> }>
}

/** 结构化题目内容：paragraph / mathInline / mathBlock / figure */
export interface ContentDoc {
  type: 'doc'
  content?: ContentNode[]
}

/** 参考答案文本块 */
export interface AnswerTextBlock {
  type: 'text'
  /** 已带 LaTeX 定界符的文本行（行内 $...$，独立公式 $$...$$） */
  text: string
}

/** 参考答案图片块：只记录裁剪坐标，渲染时从 answerImage 截取，不重复存图 */
export interface AnswerImageBlock {
  type: 'image'
  /** 相对答案原图的归一化裁剪框 [x, y, w, h] */
  bbox: [number, number, number, number]
  /** 图片显示宽度占答案区宽度的比例（0.1~1） */
  width: number
  align: 'left' | 'center' | 'right'
}

export type AnswerBlock = AnswerTextBlock | AnswerImageBlock

/**
 * 题目来源快照 —— 题目与试卷解耦的关键。
 * 录入时把试卷的分类信息「拷贝」进题目，删试卷只断 paper_id 弱引用，
 * 学科/年级/日期/类型/学员姓名全部还在，检索、练习、导出不受影响。
 */
export interface QuestionSource {
  paper_id: number | null
  paper_title: string
  subject: string
  grade: string
  exam_date: string
  kind: PaperKind
  student_name: string
  /** 录入方式，便于区分「试卷切题 / 截图速存 / 手动录入」 */
  channel: 'cut' | 'quick' | 'manual'
}

/** 掌握度：0 未掌握 / 1 半懂 / 2 已掌握 */
export type Mastery = 0 | 1 | 2

export const MASTERY_META: Record<Mastery, { label: string; short: string; className: string }> = {
  0: { label: '未掌握', short: '未', className: 'mastery-0' },
  1: { label: '半懂', short: '半', className: 'mastery-1' },
  2: { label: '已掌握', short: '会', className: 'mastery-2' }
}

export interface Question {
  id: number
  /** 跨设备同步身份键；首次同步时生成并固化，之后不再变化 */
  uid?: string
  /**
   * 同源题目标识：由「设置到其他学员」批量生成的副本都携带原题的 uid，
   * 用于判断某学员是否已拥有同一道题（重复设置时跳过）；原题本身不填。
   */
  origin_uid?: string
  /** 弱引用，可为 null（独立错题 / 试卷已删除） */
  paper_id: number | null
  /** 归属学员，可为 null（历史数据未迁移时不阻塞） */
  student_id: number | null
  /** 来源快照，唯一分类依据 */
  source: QuestionSource
  /** 题目图片（dataURL，多区域时纵向拼接）。内存中按需从 assets 加载；落库只存 imageRef */
  image: string
  /** 题目图片在 assets 里的键（落库字段；旧数据可能仍内联在 image 里） */
  imageRef?: string
  regions: Region[]
  /** 题干纯文本（用于搜索、AI 分析与导出兜底） */
  text: string
  answer: string
  /** 参考答案原图（压缩后的 dataURL）；识别成文字后仍保留备查 */
  answerImage?: string
  /** 答案原图在 assets 里的键（落库字段；旧数据可能仍内联在 answerImage 里） */
  answerImageRef?: string
  /** 参考答案结构化块（文字 + 图片），answer 由其派生；旧数据无此字段 */
  answerBlocks?: AnswerBlock[]
  /** 难度 1-5 */
  difficulty: number
  question_type: string
  created_at: string
  order: number
  knowledge: string[]
  analysis: string
  /** 结构化内容；为空表示尚未识别，仍按原图展示 */
  content?: ContentDoc
  /**
   * 图片题的导出宽度比例（0.3~1，相对内容区宽度）。
   * 缺省表示「自动」：按原图像素自适应，只缩不放。
   */
  image_scale?: number
  /** 错因标签，如「计算失误」「概念不清」 */
  error_tags: string[]
  /** 掌握度 */
  mastery: Mastery
  /** 累计做错次数（含首次录入） */
  wrong_count: number
  /** 最近一次做错时间 */
  last_wrong_at?: string
  /** 标记为已掌握的日期 YYYY-MM-DD，用于统计攻克进度 */
  mastered_at?: string
}

export interface KnowledgePoint {
  id: number
  /** 跨设备同步身份键；首次同步时生成并固化，之后不再变化 */
  uid?: string
  name: string
  parent_id: number | null
  subject: string
}

/** 导出重做单（或历史练习会话）：一次导出/重做 = 一条记录 */
export interface PracticeSession {
  id: number
  /** 跨设备同步身份键；首次同步时生成并固化，之后不再变化 */
  uid?: string
  student_id: number | null
  title: string
  /** export 导出重做单；其余值为兼容历史数据 */
  mode: 'export' | 'review' | 'custom' | 'wrong'
  question_ids: number[]
  status: 'ongoing' | 'done' | 'abandoned'
  started_at: string
  finished_at?: string
  /** 本次已掌握题数（登记后回填，便于列表直接展示） */
  right_count?: number
  /** 导出格式或补充备注 */
  note?: string
  /** 录入掌握情况后填写的教师评语 */
  teacher_comment?: string
  /** 基于本次掌握情况与教师评语生成的 AI 分析 */
  ai_analysis?: string
}

export type AttemptResult = 'right' | 'partial' | 'wrong'

/** 作答明细：统计的原子数据 */
export interface Attempt {
  id: number
  /** 跨设备同步身份键；首次同步时生成并固化，之后不再变化 */
  uid?: string
  session_id: number
  question_id: number
  student_id: number | null
  result: AttemptResult
  created_at: string
}

export type AiProvider = 'deepseek' | 'qwen' | 'siliconflow' | 'custom'

export interface AiSettings {
  provider: AiProvider
  baseUrl: string
  model: string
  /** 识图用模型；留空时沿用 model */
  visionModel: string
  apiKey: string
  temperature: number
  /** 单次回复上限，长答案/长解析需要调大 */
  maxTokens: number
  /** 请求超时（毫秒） */
  timeoutMs: number
  /** 自建网关常需要额外 header */
  extraHeaders?: Record<string, string>
}

/** 可保存的单个大模型 API 配置档案，便于在多个模型/服务商间一键切换 */
export interface AiProfile {
  id: string
  name: string
  config: AiSettings
}

/** 支持自定义的 AI 功能提示词标识 */
export type AiPromptKey =
  | 'questionLayout'
  | 'answerLayout'
  | 'recommendKnowledge'
  | 'analyzeQuestion'
  | 'statsReport'
  | 'checkinAnalysis'

/** 各 AI 功能的自定义提示词（缺省或空字符串时使用系统默认） */
export type AiPrompts = Partial<Record<AiPromptKey, string>>

/**
 * 卡片版式：每行 1 / 2 / 4 列。
 * 这里存的是「用户想要几列」，实际渲染列数由可用宽度决定（见 utils/layoutMode.ts），
 * 窄窗口会自动降级，避免卡片被压扁。
 */
export type LayoutCols = 1 | 2 | 4

export interface AppSettings {
  ai: AiSettings
  /** 多个大模型 API 配置档案；切换时同步更新上面的 ai 字段，保持全项目兼容 */
  aiProfiles?: AiProfile[]
  /** 当前启用的大模型配置档案 ID */
  activeAiProfileId?: string
  /** 各 AI 功能的自定义提示词 */
  aiPrompts?: AiPrompts
  /** 上次选中的学员，启动时恢复 */
  activeStudentId?: number | null
  /** 列表版式偏好（错题本 / 学员页共用），本机记住，不参与同步 */
  layoutCols?: LayoutCols
  /**
   * 导出「按题型分组」的默认题型顺序（如单选 → 多选 → 填空 → 实验 → 计算）。
   * 缺省或为空时沿用 DEFAULT_EXPORT_TYPE_ORDER；只在本机保存，不参与同步。
   */
  exportTypeOrder?: string[]
  /**
   * 统计时间范围（持久生效）：设置后自动用于统计页与 AI 分析。
   * 两端都可为空字符串，表示该端不限；整体为 null 或两端皆空表示「全部时间」。
   */
  statsRange?: StatsRange | null
  /** WebDAV 同步配置；密码只存本机数据库，且不参与同步上传 */
  webdav?: WebdavSettings
}

/** WebDAV 同步配置（本机专用：不会被同步到远端） */
export interface WebdavSettings {
  /** 服务器地址，含远端目录，如 https://dav.example.com/dav/cuoti */
  url: string
  username: string
  password: string
  /** 快照文件名，相对上面的地址 */
  remotePath: string
  /** 单次请求超时（毫秒）；缺省 60s，题库大/上行慢时可在设置里调到 120s */
  timeoutMs?: number
  /** 自签名证书时忽略校验 */
  insecure: boolean
  /** 本机标识，用于快照溯源，不影响合并 */
  deviceId?: string
  /** 最近一次成功同步时间（ISO） */
  lastSyncAt?: string
}

/** 统计范围：本地日期键 YYYY-MM-DD，含首尾 */
export interface StatsRange {
  from: string
  to: string
}

export interface StoredFile {
  paper_id: number
  name: string
  data: ArrayBuffer
}

export interface ExportOptions {
  title: string
  subtitle: string
  showAnswer: boolean
  onePerPage: boolean
  showNumber: boolean
  pageSize: 'a4' | 'letter'
  margin: number
  scale: number
  fileName: string
  /**
   * 题目内容来源：
   * - auto（默认）：有题目文档的题按排版内容导出，未识别的题按原图导出
   * - image：全部题目一律导出原图，忽略已识别的题目文档
   *
   * 该选项与「是否已识别」无关，任何状态下都可选。
   */
  contentMode?: 'auto' | 'image'
}

/**
 * 年级选项：区分上/下学期（同一学年两个学期分开统计，便于按学期筛选与对比）。
 * 分组只影响下拉展示顺序（小学 → 初中 → 高中），值本身是扁平字符串。
 */
export const GRADE_GROUPS: { label: string; options: string[] }[] = [
  {
    label: '小学',
    options: [
      '一年级上', '一年级下',
      '二年级上', '二年级下',
      '三年级上', '三年级下',
      '四年级上', '四年级下',
      '五年级上', '五年级下',
      '六年级上', '六年级下'
    ]
  },
  {
    label: '初中',
    options: ['七年级上', '七年级下', '八年级上', '八年级下', '九年级上', '九年级下']
  },
  {
    label: '高中',
    options: ['高一上', '高一下', '高二上', '高二下', '高三上', '高三下']
  }
]

export const GRADES = GRADE_GROUPS.flatMap((group) => group.options)

/**
 * 年级排序权重：精确匹配优先；旧数据里不带学期的值（如「高一」「九年级」）
 * 归到对应年级的首位，不会因为不在新列表里就被甩到最后。
 */
export function gradeRank(grade: string): number {
  const value = (grade ?? '').trim()
  if (!value) return GRADES.length
  const exact = GRADES.indexOf(value)
  if (exact !== -1) return exact
  const base = value.replace(/(上|下)学期?$/, '')
  const index = GRADES.findIndex((item) => item.startsWith(base))
  return index === -1 ? GRADES.length : index
}
export const QUESTION_TYPES = ['单选题', '多选题', '填空题', '判断题', '解答题', '计算题', '实验题', '阅读理解', '作文题', '其他']

/**
 * 导出「按题型分组」的默认顺序：单选 → 多选 → 填空 → 实验 → 计算，
 * 其余题型（判断题 / 解答题 / 阅读理解 / 作文题 / 其他）按 QUESTION_TYPES 的先后接在后面。
 * 用户可在「设置 → 导出默认题型顺序」中调整并保存，未自定义时沿用此顺序。
 */
const EXPORT_TYPE_PRIORITY = ['单选题', '多选题', '填空题', '实验题', '计算题']
export const DEFAULT_EXPORT_TYPE_ORDER: string[] = [
  ...EXPORT_TYPE_PRIORITY,
  ...QUESTION_TYPES.filter((type) => !EXPORT_TYPE_PRIORITY.includes(type))
]

/**
 * 常用学科候选。
 * 学科本身是自由文本（可填「道德与法治」这类冷门科目），这里只作为输入建议与快捷按钮。
 */
export const COMMON_SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物', '政治', '历史', '地理', '科学', '信息技术']

export const DIFFICULTY_LABELS: Record<number, string> = {
  1: '很容易',
  2: '较容易',
  3: '中等',
  4: '较难',
  5: '很难'
}

export const TYPE_BADGE_CLASS: Record<string, string> = {
  单选题: 'badge-blue',
  多选题: 'badge-indigo',
  填空题: 'badge-teal',
  判断题: 'badge-amber',
  解答题: 'badge-violet',
  计算题: 'badge-cyan',
  实验题: 'badge-orange',
  阅读理解: 'badge-pink',
  作文题: 'badge-rose',
  其他: 'badge-gray'
}

/** 默认错因词表；用户可自由增删（自定义的会并入筛选下拉） */
export const DEFAULT_ERROR_TAGS = [
  '概念不清',
  '公式记错',
  '计算失误',
  '审题不清',
  '方法不会',
  '步骤跳跃',
  '时间不够',
  '粗心抄错',
  '知识遗忘'
]
