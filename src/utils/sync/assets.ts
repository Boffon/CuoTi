import type { SyncRow } from './types'
import { hashValue } from './stable'

/**
 * 同步快照 v2 的题图资源约定。
 *
 * 旧版 v1 快照把每道题的原图 / 答案图以内联 dataURL 塞进 JSON（184 题约 70 MB），
 * 每次同步都要整份拉取与上传。v2 改成：
 *   - 快照本体只保留题目行与图片引用（imageRef / answerImageRef），体积通常在几百 KB；
 *   - 每张图片单独存成与快照同目录的资源文件：`<快照路径>.<规整后的引用名>`，内容为该图的 dataURL；
 *   - 只上传合并结果里新增引用的图片，删除题目后清理远端不再被引用的图片。
 */

export const SYNC_ASSET_FIELDS = ['image', 'answerImage'] as const
export type SyncAssetField = (typeof SYNC_ASSET_FIELDS)[number]

export const SYNC_REF_FIELDS = ['imageRef', 'answerImageRef'] as const
export type SyncRefField = (typeof SYNC_REF_FIELDS)[number]

const REF_FIELD: Record<SyncAssetField, SyncRefField> = {
  image: 'imageRef',
  answerImage: 'answerImageRef'
}

/** 资源文件名：`<快照路径>.<引用名规整>`，如 `cuoti-sync.json.qimg-q-1a2b...`（与快照同目录，无需新建目录） */
export function assetPathOf(snapshotPath: string, ref: string): string {
  return `${snapshotPath}.${ref.replace(/[^A-Za-z0-9-]/g, '-')}`
}

/** 资源文件的完整 URL：baseUrl 是已规范化的目录地址（不含末尾斜杠） */
export function assetUrlOf(baseUrl: string, snapshotPath: string, ref: string): string {
  const encoded = assetPathOf(snapshotPath, ref)
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${baseUrl}/${encoded}`
}

/** 合并结果里所有题目引用到的图片 ref（去重，保持出现顺序） */
export function collectAssetRefs(rows: readonly SyncRow[]): string[] {
  const refs: string[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    for (const field of SYNC_REF_FIELDS) {
      const ref = row[field]
      if (typeof ref === 'string' && ref && !seen.has(ref)) {
        seen.add(ref)
        refs.push(ref)
      }
    }
  }
  return refs
}

/**
 * 旧版快照（v1）把 dataURL 内联在题目行里；迁移时按内容生成跨设备一致的引用名，
 * 这样两台设备各自迁移同一份旧快照会得到相同的 ref，合并时不会互相冲突。
 */
export function legacyAssetRef(field: SyncAssetField, dataUrl: string): string {
  const safe = hashValue(dataUrl).replace(/[^a-zA-Z0-9]/g, '')
  return `qimg:${field === 'image' ? 'q' : 'a'}:L${safe}`
}

/**
 * 把一行题目里遗留的内联 dataURL 改成 v2 引用形态：
 * 删掉 image / answerImage 字段，写入 imageRef / answerImageRef，并把 dataURL 收集到 out 供落库。
 * 没有需要改动的行直接返回原对象。
 */
export function liftInlineAssets(row: SyncRow, out: Map<string, string>): SyncRow {
  let changed = false
  const next: SyncRow = { ...row }
  for (const field of SYNC_ASSET_FIELDS) {
    const value = next[field]
    if (value === undefined) continue
    delete next[field]
    changed = true
    if (typeof value !== 'string' || !value.startsWith('data:')) continue
    const refField = REF_FIELD[field]
    const existing = typeof next[refField] === 'string' && next[refField] ? (next[refField] as string) : ''
    const ref = existing || legacyAssetRef(field, value)
    next[refField] = ref
    if (!out.has(ref)) out.set(ref, value)
  }
  return changed ? next : row
}

/** 小型并发池：限制同时在飞的请求数（图片多时避免一次打满连接），不要求完成顺序 */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (!items.length) return
  let next = 0
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      await worker(items[index], index)
    }
  })
  await Promise.all(lanes)
}
