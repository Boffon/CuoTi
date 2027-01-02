import { watch } from 'vue'
import { db, repositories } from '../db'
import { disposeAllSources } from '../utils/source'
import type { AppSettings, Question, StatsRange } from '../types'
import { defaultSettings, resetBatchLayout, state, ui } from './state'
import { normalizeAiProfiles, saveSettings, setActiveStudent } from './settings'
import { normalizeLoadedQuestion } from './questions'
import { normalizeLayoutCols } from '../utils/layoutMode'
import { normalizeExportTypeOrder } from '../utils/questionOrder'
import { migrateInlineQuestionImages } from './questionRepo'
import { setActivePrompts } from '../utils/prompts'

export * from './state'
export * from './students'
export * from './papers'
export * from './questions'
export * from './questionShare'
export * from './practice'
export * from './settings'
export * from './sync'

const PRESET_CLEANUP_KEY = 'knowledge-preset-cleanup-v1'

/** 旧版本曾写入一批预置知识点；迁移后清掉从未被引用的，避免污染新库 */
const LEGACY_SEED_KNOWLEDGE: Record<string, string[]> = {
  物理: [
    '运动的描述', '匀变速直线运动', '相互作用与力', '牛顿运动定律', '曲线运动', '万有引力',
    '机械能守恒', '静电场', '恒定电流', '磁场', '电磁感应', '交变电流', '光的折射与反射',
    '机械振动与机械波', '动量守恒', '热学基础'
  ],
  数学: [
    '集合与常用逻辑用语', '函数与导数', '三角函数', '平面向量', '数列', '不等式',
    '立体几何', '解析几何', '概率与统计', '复数', '排列组合', '算法初步'
  ],
  化学: [
    '物质的分类与转化', '化学计量', '离子反应', '氧化还原反应', '金属及其化合物',
    '非金属及其化合物', '化学反应速率与平衡', '水溶液中的离子平衡', '电化学',
    '有机化合物', '化学实验基础'
  ],
  英语: ['语法填空', '完形填空', '阅读理解', '七选五', '书面表达', '听力理解', '词汇与短语', '定语从句', '时态与语态'],
  语文: ['现代文阅读', '文言文阅读', '古诗词鉴赏', '语言文字运用', '名篇名句默写', '作文', '文学类文本', '实用类文本'],
  生物: ['细胞的分子组成', '细胞的结构与功能', '细胞的代谢', '细胞的生命历程', '遗传的基本规律', '基因的表达', '变异与育种', '生命活动的调节', '生态系统', '生物技术实践'],
  历史: ['古代中国政治制度', '近代中国民主革命', '现代中国外交', '古代世界经济', '近代世界经济', '世界现代史', '史学素养'],
  地理: ['地球与地图', '大气运动', '水循环与洋流', '地貌形成', '人口与城市', '农业与工业区位', '区域可持续发展', '地理信息技术'],
  政治: ['经济生活', '政治生活', '文化生活', '生活与哲学', '当代国际政治与经济']
}

async function cleanupLegacyPresetKnowledge(): Promise<void> {
  const done = await db.get<{ key: string; value: boolean }>('settings', PRESET_CLEANUP_KEY)
  if (done?.value) return
  const presetNames = new Set(Object.values(LEGACY_SEED_KNOWLEDGE).flat())
  const usedNames = new Set(state.questions.flatMap((q) => q.knowledge))
  const removable = state.knowledge.filter((k) => presetNames.has(k.name) && !usedNames.has(k.name))
  for (const row of removable) await db.remove('knowledge', row.id)
  const removedIds = new Set(removable.map((row) => row.id))
  state.knowledge = state.knowledge.filter((row) => !removedIds.has(row.id))
  await db.put('settings', { key: PRESET_CLEANUP_KEY, value: true })
}

/** 旧版设置里已下线的字段：读入时直接丢弃，不再沿用也不再参与同步 */
const LEGACY_SETTINGS_KEYS = ['reviewIntervals', 'lessonIntervalDays', 'reviewLessonSteps'] as const

function mergeSettings(saved: AppSettings | undefined): AppSettings {
  const merged: AppSettings = !saved
    ? structuredClone(defaultSettings)
    : {
        ...defaultSettings,
        ...saved,
        ai: { ...defaultSettings.ai, ...(saved.ai ?? {}) },
        aiPrompts: saved.aiPrompts ? { ...saved.aiPrompts } : {}
      }
  for (const key of LEGACY_SETTINGS_KEYS) delete (merged as unknown as Record<string, unknown>)[key]
  const normalized = normalizeAiProfiles(merged)
  return {
    ...merged,
    ai: normalized.ai,
    aiProfiles: normalized.aiProfiles,
    activeAiProfileId: normalized.activeAiProfileId,
    // 未自定义（缺省 / 空 / 旧数据）时回落到默认题型顺序，并补齐缺失的已知题型
    exportTypeOrder: normalizeExportTypeOrder(merged.exportTypeOrder)
  }
}

/**
 * 清理旧版本留下的废弃字段（复习排程 / 重点标记 / 下次上课日 / 作答耗时）。
 * 不清理的话这些字段会一直跟着记录走，还会被同步快照原样上传。
 * 只改写真正带废弃字段的行，其余数据不动。
 */
async function cleanupDeprecatedFields(): Promise<void> {
  const dropKeys = (row: object, keys: readonly string[]): boolean => {
    let touched = false
    for (const key of keys) {
      if (key in row) {
        delete (row as Record<string, unknown>)[key]
        touched = true
      }
    }
    return touched
  }

  for (const question of state.questions as unknown as Record<string, unknown>[]) {
    if (dropKeys(question, ['review', 'starred'])) {
      await db.put('questions', JSON.parse(JSON.stringify(question)) as Question)
    }
  }
  for (const student of state.students as unknown as Record<string, unknown>[]) {
    if (dropKeys(student, ['next_lesson_at'])) {
      await db.put('students', JSON.parse(JSON.stringify(student)))
    }
  }
  for (const attempt of state.attempts as unknown as Record<string, unknown>[]) {
    if (dropKeys(attempt, ['duration_ms', 'answer_text'])) {
      await db.put('attempts', JSON.parse(JSON.stringify(attempt)))
    }
  }
}

export async function initStore(): Promise<void> {
  if (state.ready) return
  const [students, papers, questions, knowledge, sessions, attempts, settings] = await Promise.all([
    repositories.students(),
    repositories.papers(),
    repositories.questions(),
    repositories.knowledge(),
    repositories.sessions(),
    repositories.attempts(),
    repositories.settings()
  ])
  state.students = students.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  state.papers = papers.sort((a, b) => b.created_at.localeCompare(a.created_at))
  state.questions = questions
    .sort((a, b) => a.order - b.order)
    .map((question) => normalizeLoadedQuestion(question as Question))
  state.knowledge = knowledge.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  state.sessions = sessions.sort((a, b) => b.started_at.localeCompare(a.started_at))
  state.attempts = attempts.sort((a, b) => a.created_at.localeCompare(b.created_at))
  state.settings = mergeSettings(settings)
  setActivePrompts(state.settings.aiPrompts)
  // 版式偏好跟着设置走；老数据没有这个字段就落到默认双列
  ui.layoutCols = normalizeLayoutCols(state.settings.layoutCols)

  await cleanupLegacyPresetKnowledge()
  await cleanupDeprecatedFields()
  await migrateInlineQuestionImages()

  // 恢复上次选中的学员；没有就取第一个未归档的
  suppressStudentSync = true
  try {
    const saved = state.settings.activeStudentId
    const exists = saved != null && state.students.some((s) => s.id === saved)
    ui.activeStudentId = exists ? (saved as number) : state.students.find((s) => !s.archived)?.id ?? null
    if (!ui.activePaperId) ui.activePaperId = state.papers[0]?.id ?? null
  } finally {
    suppressStudentSync = false
  }
  state.ready = true
}

export async function reloadStore(): Promise<void> {
  resetBatchLayout()
  state.ready = false
  state.students = []
  state.papers = []
  state.questions = []
  state.knowledge = []
  state.sessions = []
  state.attempts = []
  ui.activeStudentId = null
  ui.activePaperId = null
  ui.activeQuestionId = null
  ui.pendingPaperId = null
  ui.exportIds = []
  ui.bankKeyword = ''
  ui.cutPageByPaper = {}
  ui.pendingAnswers = []
  ui.activePendingAnswerId = null
  ui.practiceSessionId = null
  ui.exportTab = 'export'
  sessionStorage.removeItem('cuoti.pending-answer')
  await disposeAllSources()
  await initStore()
}

/**
 * 设置统计时间范围并持久化：下次启动、统计页与 AI 分析都会自动沿用。
 * 传 null 表示恢复「全部时间」。
 */
export async function setStatsRange(range: StatsRange | null): Promise<void> {
  await saveSettings({ statsRange: range })
}

/** 清空统计范围（等同「全部时间」） */
export async function clearStatsRange(): Promise<void> {
  await saveSettings({ statsRange: null })
}

/**
 * 把当前学员切到某份试卷的归属学员。
 *
 * 错题本、练习、统计、速存都以 activeStudentId 为口径；而试卷可能属于另一个学员
 * （典型场景：在录入页给学员 B 建卷，侧栏还停在学员 A）。只要开始操作这份试卷，
 * 当前学员就必须跟着它走，否则录完答案跳回错题本看到的是 A 的题目。
 */
export async function syncStudentOfPaper(paperId: number | null | undefined): Promise<number | null> {
  if (paperId == null) return ui.activeStudentId
  const paper = state.papers.find((p) => p.id === paperId)
  if (!paper?.student_id) return ui.activeStudentId
  if (ui.activeStudentId !== paper.student_id) await setActiveStudent(paper.student_id)
  return ui.activeStudentId
}

/** 把当前学员切到「待处理答案框」所属试卷的学员（答案框一定源自某份试卷） */
export async function syncStudentOfPendingAnswer(pendingId: number | null | undefined): Promise<number | null> {
  if (pendingId == null) return ui.activeStudentId
  const pending = ui.pendingAnswers.find((item) => item.id === pendingId)
  return syncStudentOfPaper(pending?.paperId ?? null)
}

/**
 * 启动恢复期间关闭自动同步：那时恢复的是「用户上次选的学员」，
 * 不该被「最近一份试卷」覆盖。用户一旦开始切换试卷或选择答案框，同步重新生效。
 */
let suppressStudentSync = false

// 切换试卷即切换上下文；sync flush 是为了让后面依赖 activeStudentId 的代码立刻读到新值
watch(
  () => ui.activePaperId,
  (paperId) => {
    if (suppressStudentSync) return
    void syncStudentOfPaper(paperId)
  },
  { flush: 'sync' }
)

// 待处理答案框一被激活就切到它的学员，保证题库列表里能找到目标题
watch(
  () => ui.activePendingAnswerId,
  (pendingId) => {
    if (suppressStudentSync) return
    void syncStudentOfPendingAnswer(pendingId)
  },
  { flush: 'sync' }
)
