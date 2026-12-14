import { repositories } from '../db'
import type { AiProfile, AiPrompts, AiSettings, AppSettings, LayoutCols } from '../types'
import { normalizeLayoutCols } from '../utils/layoutMode'
import { DEFAULT_PROMPTS, setActivePrompts } from '../utils/prompts'
import { defaultSettings, state, ui } from './state'

const PROVIDER_LABELS: Record<AiSettings['provider'], string> = {
  siliconflow: '硅基流动',
  deepseek: 'DeepSeek',
  qwen: '通义千问',
  custom: '自定义模型'
}

export function defaultProfileName(config: AiSettings): string {
  const base = PROVIDER_LABELS[config.provider] ?? '自定义模型'
  const model = (config.model || config.visionModel || '').trim()
  if (!model) return base
  const short = model.includes('/') ? model.split('/').pop()! : model
  return `${base} · ${short.slice(0, 18)}`
}

export function newProfileId(): string {
  return `ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

/** 补齐并规整多模型配置档案（兼容旧版单配置数据，自动迁移成第一条档案） */
export function normalizeAiProfiles(settings: AppSettings): {
  aiProfiles: AiProfile[]
  activeAiProfileId: string
  ai: AiSettings
} {
  const baseAi: AiSettings = { ...defaultSettings.ai, ...(settings.ai ?? {}) }
  const rawList = Array.isArray(settings.aiProfiles) ? settings.aiProfiles : []
  const profiles: AiProfile[] = rawList
    .filter((item): item is AiProfile => !!item && typeof item.id === 'string' && !!item.id)
    .map((item) => ({
      id: item.id,
      name: (item.name ?? '').trim() || defaultProfileName({ ...defaultSettings.ai, ...(item.config ?? {}) }),
      config: { ...defaultSettings.ai, ...(item.config ?? {}) }
    }))

  if (!profiles.length) {
    profiles.push({
      id: 'default',
      name: defaultProfileName(baseAi),
      config: baseAi
    })
  }

  const active =
    profiles.find((item) => item.id === settings.activeAiProfileId) ??
    profiles[0]

  return {
    aiProfiles: profiles,
    activeAiProfileId: active.id,
    ai: { ...defaultSettings.ai, ...active.config }
  }
}

/**
 * 设置写入。单独成文件是为了让「同步」模块也能保存设置，
 * 又不至于和 store/index.ts 形成循环依赖。
 */
export async function saveSettings(patch: Partial<AppSettings>): Promise<void> {
  const next: AppSettings = {
    ...state.settings,
    ...patch,
    ai: { ...state.settings.ai, ...(patch.ai ?? {}) },
    webdav: patch.webdav ? { ...(state.settings.webdav ?? {}), ...patch.webdav } : state.settings.webdav
  }
  if (patch.aiPrompts !== undefined) {
    setActivePrompts(next.aiPrompts)
  }
  state.settings = next
  // 浏览器后端是 IndexedDB，无法克隆 Vue 的响应式代理（webdav / ai 都是嵌套对象），
  // 写库前统一转纯 JSON，和桌面端 Rust 侧的行为保持一致。
  await repositories.saveSettings(JSON.parse(JSON.stringify(next)) as AppSettings)
}

/** 切换当前启用的大模型配置档案（无需重填密钥，立即全局生效） */
export async function switchAiProfile(profileId: string): Promise<AiProfile | null> {
  const { aiProfiles } = normalizeAiProfiles(state.settings)
  const target = aiProfiles.find((item) => item.id === profileId)
  if (!target) return null
  await saveSettings({
    aiProfiles,
    activeAiProfileId: target.id,
    ai: { ...defaultSettings.ai, ...target.config }
  })
  return target
}

/** 新建或更新大模型配置档案 */
export async function upsertAiProfile(profile: AiProfile, activate = true): Promise<AiProfile> {
  const { aiProfiles, activeAiProfileId } = normalizeAiProfiles(state.settings)
  const cleanConfig: AiSettings = { ...defaultSettings.ai, ...profile.config }
  const nextProfile: AiProfile = {
    id: profile.id || newProfileId(),
    name: profile.name.trim() || defaultProfileName(cleanConfig),
    config: cleanConfig
  }
  const index = aiProfiles.findIndex((item) => item.id === nextProfile.id)
  const nextList = [...aiProfiles]
  if (index >= 0) nextList[index] = nextProfile
  else nextList.push(nextProfile)

  const shouldActivate = activate || activeAiProfileId === nextProfile.id
  const nextActiveId = shouldActivate ? nextProfile.id : activeAiProfileId
  const activeProfile = nextList.find((item) => item.id === nextActiveId) ?? nextProfile

  await saveSettings({
    aiProfiles: nextList,
    activeAiProfileId: activeProfile.id,
    ai: { ...defaultSettings.ai, ...activeProfile.config }
  })
  return nextProfile
}

/** 删除一个大模型配置档案（至少保留 1 个） */
export async function deleteAiProfile(profileId: string): Promise<boolean> {
  const { aiProfiles, activeAiProfileId } = normalizeAiProfiles(state.settings)
  if (aiProfiles.length <= 1) return false
  const nextList = aiProfiles.filter((item) => item.id !== profileId)
  if (nextList.length === aiProfiles.length) return false
  const nextActive = nextList.find((item) => item.id === activeAiProfileId) ?? nextList[0]
  await saveSettings({
    aiProfiles: nextList,
    activeAiProfileId: nextActive.id,
    ai: { ...defaultSettings.ai, ...nextActive.config }
  })
  return true
}

/** 保存自定义 AI 提示词（与默认值相同或为空的项自动清除，恢复默认行为） */
export async function saveAiPrompts(prompts: AiPrompts): Promise<void> {
  const cleaned: AiPrompts = {}
  for (const [key, raw] of Object.entries(prompts) as [keyof AiPrompts, string | undefined][]) {
    const value = (raw ?? '').trim()
    if (value && value !== DEFAULT_PROMPTS[key].trim()) {
      cleaned[key] = value
    }
  }
  setActivePrompts(cleaned)
  await saveSettings({ aiPrompts: cleaned })
}

/** 一键恢复全部 AI 功能为出厂默认提示词 */
export async function resetAllAiPrompts(): Promise<void> {
  setActivePrompts({})
  await saveSettings({ aiPrompts: {} })
}

/** 切换当前学员，并记住选择（相同值直接返回，避免频繁写盘） */
export async function setActiveStudent(studentId: number | null): Promise<void> {
  if (ui.activeStudentId === studentId) return
  ui.activeStudentId = studentId
  await saveSettings({ activeStudentId: studentId })
}

/**
 * 切换列表版式（每行 1/2/4 列）。
 * 先改内存让界面立刻重排，再落库记住；写盘失败也不回滚——版式只是显示偏好。
 */
export async function setLayoutCols(cols: LayoutCols): Promise<void> {
  const next = normalizeLayoutCols(cols)
  if (ui.layoutCols === next) return
  ui.layoutCols = next
  await saveSettings({ layoutCols: next })
}
