import { reactive } from 'vue'
import { DEFAULT_LESSON_INTERVAL_DAYS, DEFAULT_REVIEW_LESSON_STEPS, type AppSettings, type Attempt, type KnowledgePoint, type LayoutCols, type Paper, type PracticeSession, type Question, type Region, type Student } from '../types'
import { DEFAULT_SYNC_TIMEOUT_MS } from '../utils/webdav'

export type ViewKey = 'students' | 'import' | 'cut' | 'bank' | 'export' | 'stats' | 'settings'

/** 标记「添加答案」模式是否进行中；仅用于刷新后提示，不保存区域数据 */
export const PENDING_ANSWER_FLAG = 'cuoti.pending-answer'

/** 「添加答案」暂存的答案框（仅内存，跨视图传递；刷新页面才会丢失） */
export interface PendingAnswer {
  /** 会话内唯一 id，用作渲染 key；界面编号按数组顺序实时重排 */
  id: number
  paperId: number
  region: Region
  /**
   * 框选当下就裁好的答案原图（dataURL）。
   * 存着它，「仅存答案图」就不再依赖原始试卷文件是否还在、能否重新渲染。
   */
  image?: string
  createdAt: string
}

export interface UiState {
  view: ViewKey
  /** 当前学员：导入、题库、练习、统计默认只看他/她 */
  activeStudentId: number | null
  activePaperId: number | null
  activeQuestionId: number | null
  /** 从其他视图跳入题库后，需要自动打开的题目文档 id */
  pendingPaperId: number | null
  /** 题库勾选：用于导出、批量编辑与自选练习 */
  exportIds: number[]
  /** 独立的复习勾选集合；与导出勾选分离，避免一次复习改动导出清单 */
  reviewIds: number[]
  /** 列表版式：每行 1 / 2 / 4 列（跨页面共用一份偏好，随设置持久化） */
  layoutCols: LayoutCols
  bankKeyword: string
  /** 每份试卷最后浏览的页码，切换视图/试卷后恢复 */
  cutPageByPaper: Record<number, number>
  /** 切割页暂存的答案区域，用于跳转题库选择目标题目 */
  pendingAnswers: PendingAnswer[]
  activePendingAnswerId: number | null
  /** 正在查看/登记的重做单 id */
  practiceSessionId: number | null
  /** 导出页子标签：export 导出卷 / checkin 重做单登记 */
  exportTab: 'export' | 'checkin'
}

export const defaultSettings: AppSettings = {
  ai: {
    provider: 'siliconflow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: '',
    visionModel: '',
    apiKey: '',
    temperature: 0.2,
    maxTokens: 2048,
    timeoutMs: 60000
  },
  activeStudentId: null,
  lessonIntervalDays: DEFAULT_LESSON_INTERVAL_DAYS,
  reviewLessonSteps: DEFAULT_REVIEW_LESSON_STEPS,
  // 默认双列：和改造前 auto-fill（正文 ~700px 时正好两列）视觉一致
  layoutCols: 2,
  // WebDAV 默认空配置：字段先占位，设置页才有一个可编辑、可校验的对象
  webdav: {
    url: '',
    username: '',
    password: '',
    remotePath: 'cuoti-sync.json',
    timeoutMs: DEFAULT_SYNC_TIMEOUT_MS,
    insecure: false
  }
}

export const state = reactive({
  ready: false,
  students: [] as Student[],
  papers: [] as Paper[],
  questions: [] as Question[],
  knowledge: [] as KnowledgePoint[],
  sessions: [] as PracticeSession[],
  attempts: [] as Attempt[],
  settings: structuredClone(defaultSettings) as AppSettings
})

export const ui = reactive<UiState>({
  view: 'students',
  activeStudentId: null,
  activePaperId: null,
  activeQuestionId: null,
  pendingPaperId: null,
  exportIds: [],
  reviewIds: [],
  layoutCols: 2,
  bankKeyword: '',
  cutPageByPaper: {},
  pendingAnswers: [],
  activePendingAnswerId: null,
  practiceSessionId: null,
  exportTab: 'export'
})

let pendingAnswerSeq = 0

/** 「一键识别」批量任务状态：放在 store 中，切换视图后任务与进度仍然保留 */
export interface BatchLayoutState {
  running: boolean
  stopping: boolean
  current: string
  done: number
  total: number
  failed: string[]
  /** 每次启动/重置自增，用于丢弃旧任务迟到的结果 */
  runId: number
}

export const batchLayout = reactive<BatchLayoutState>({
  running: false,
  stopping: false,
  current: '',
  done: 0,
  total: 0,
  failed: [],
  runId: 0
})

export function beginBatchLayout(total: number): number {
  batchLayout.runId += 1
  batchLayout.running = true
  batchLayout.stopping = false
  batchLayout.current = ''
  batchLayout.done = 0
  batchLayout.total = total
  batchLayout.failed = []
  return batchLayout.runId
}

export function resetBatchLayout(): void {
  batchLayout.runId += 1
  batchLayout.running = false
  batchLayout.stopping = false
  batchLayout.current = ''
  batchLayout.done = 0
  batchLayout.total = 0
  batchLayout.failed = []
}

/** 新增一个待处理答案框，并设为当前操作项 */
export function addPendingAnswer(paperId: number, region: Region, image?: string): PendingAnswer {
  pendingAnswerSeq += 1
  const item: PendingAnswer = {
    id: pendingAnswerSeq,
    paperId,
    region: { ...region },
    image: image || undefined,
    createdAt: new Date().toISOString()
  }
  ui.pendingAnswers = [...ui.pendingAnswers, item]
  ui.activePendingAnswerId = item.id
  sessionStorage.setItem(PENDING_ANSWER_FLAG, '1')
  return item
}

/** 给已存在的答案框补上裁好的原图（重复框选同一区域、或首次裁图失败后补裁） */
export function setPendingAnswerImage(id: number, image: string): void {
  if (!image) return
  const index = ui.pendingAnswers.findIndex((item) => item.id === id)
  if (index === -1) return
  ui.pendingAnswers[index] = { ...ui.pendingAnswers[index], image }
}

/** 移除一个待处理答案框；还剩其它框时自动选中相邻的一个 */
export function removePendingAnswer(id: number): void {
  const index = ui.pendingAnswers.findIndex((item) => item.id === id)
  if (index === -1) return
  const rest = ui.pendingAnswers.filter((item) => item.id !== id)
  ui.pendingAnswers = rest
  if (ui.activePendingAnswerId === id) {
    ui.activePendingAnswerId = rest[Math.min(index, rest.length - 1)]?.id ?? null
  }
  if (!rest.length) {
    ui.activePendingAnswerId = null
    sessionStorage.removeItem(PENDING_ANSWER_FLAG)
  }
}
