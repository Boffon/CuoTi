import { repositories } from '../db'
import type { AppSettings, LayoutCols } from '../types'
import { normalizeLayoutCols } from '../utils/layoutMode'
import { state, ui } from './state'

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
  state.settings = next
  // 浏览器后端是 IndexedDB，无法克隆 Vue 的响应式代理（webdav / ai 都是嵌套对象），
  // 写库前统一转纯 JSON，和桌面端 Rust 侧的行为保持一致。
  await repositories.saveSettings(JSON.parse(JSON.stringify(next)) as AppSettings)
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
