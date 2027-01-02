import { reactive, toRaw } from 'vue'
import { assets } from '../db'
import type { Question } from '../types'

/** 题目里的两类图片字段：题干原图与答案原图 */
export const QUESTION_IMAGE_FIELDS = ['image', 'answerImage'] as const
export type QuestionImageField = (typeof QUESTION_IMAGE_FIELDS)[number]

const REF_FIELD: Record<QuestionImageField, 'imageRef' | 'answerImageRef'> = {
  image: 'imageRef',
  answerImage: 'answerImageRef'
}

/**
 * 已加载的图片 dataURL 缓存（键 = 资源名）。
 * 做成响应式：模板读到 `question.image` 时会建立依赖，
 * 图片异步取回后写入缓存，界面自动刷新，无需在每个页面手写加载逻辑。
 */
const imageCache = reactive<Record<string, string>>({})
const loading = new Map<string, Promise<void>>()

/** 生成跨设备无关的本地资源名；`qimg:` 前缀用于和原始试卷 `source:` 区分 */
export function newImageRef(field: QuestionImageField): string {
  const cryptoRef = globalThis.crypto as Crypto | undefined
  const uuid = cryptoRef?.randomUUID
    ? cryptoRef.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `qimg:${field === 'image' ? 'q' : 'a'}:${uuid}`
}

export function isDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('data:')
}

function splitDataUrl(dataUrl: string): { mime: string; base64: string } {
  const match = /^data:([^;,]*)(?:;[^,]*)?;base64,(.*)$/s.exec(dataUrl)
  if (!match) throw new Error('图片不是合法的 base64 dataURL')
  return { mime: match[1] || 'image/png', base64: match[2] }
}

function dataUrlOf(mime: string, base64: string): string {
  return `data:${mime || 'image/png'};base64,${base64}`
}

function labelOf(field: QuestionImageField): string {
  return field === 'image' ? '题目原图' : '答案原图'
}

/** 从 assets 加载一张图片到内存缓存（同一张图并发只取一次） */
export function loadImageRef(ref: string): Promise<void> {
  if (ref in imageCache) return Promise.resolve()
  const pending = loading.get(ref)
  if (pending) return pending
  const task = assets
    .get(ref)
    .then((row) => {
      imageCache[ref] = row ? dataUrlOf(row.mime, row.data) : ''
    })
    .catch(() => {
      imageCache[ref] = ''
    })
    .finally(() => loading.delete(ref))
  loading.set(ref, task)
  return task
}

/** 写入图片资源并同步缓存；同值直接跳过，避免重复写库 */
export async function putImageAsset(ref: string, dataUrl: string, field: QuestionImageField): Promise<void> {
  if (imageCache[ref] === dataUrl) return
  const { mime, base64 } = splitDataUrl(dataUrl)
  await assets.put({ name: ref, mime, label: labelOf(field), data: base64 })
  imageCache[ref] = dataUrl
}

export async function deleteImageAsset(ref: string): Promise<void> {
  try {
    await assets.remove(ref)
  } catch {
    // 资源已不存在时忽略删除错误
  }
  delete imageCache[ref]
}

/** 清空内存里的图片缓存（清空题库数据 / 切换数据目录 / 测试模拟新设备时用） */
export function clearImageCache(): void {
  for (const key of Object.keys(imageCache)) delete imageCache[key]
  loading.clear()
}

/** 读取外置图片（dataURL）；本地没有返回 null。不触发懒加载 getter，供同步等显式读写使用 */
export async function readImageAsset(ref: string): Promise<string | null> {
  const cached = imageCache[ref]
  if (cached) return cached
  const row = await assets.get(ref)
  if (!row) return null
  const value = dataUrlOf(row.mime, row.data)
  imageCache[ref] = value
  return value
}

/** 写入外置图片（dataURL）；本地已有则跳过。同步拉取远端资源 / 迁移旧快照时使用 */
export async function writeImageAsset(ref: string, value: string): Promise<void> {
  const existing = await assets.get(ref)
  if (existing) {
    if (!imageCache[ref]) imageCache[ref] = dataUrlOf(existing.mime, existing.data)
    return
  }
  const { mime, base64 } = splitDataUrl(value)
  const label = ref.startsWith('qimg:a') ? '答案原图' : '题目原图'
  await assets.put({ name: ref, mime, label, data: base64 })
  imageCache[ref] = value
}

export function imageRefOf(question: Question, field: QuestionImageField): string | undefined {
  return question[REF_FIELD[field]]
}

export function setImageRef(question: Question, field: QuestionImageField, ref: string | undefined): void {
  if (ref) question[REF_FIELD[field]] = ref
  else delete question[REF_FIELD[field]]
}

/** 删除仍内联在题目对象上的 dataURL 字段（不触发 getter） */
export function removeInlineImageField(question: Question, field: QuestionImageField): void {
  delete (toRaw(question) as unknown as Record<string, unknown>)[field]
}

/**
 * 给题目挂上惰性图片属性：
 * 读 `question.image` / `question.answerImage` 时从缓存取值，未加载则触发异步加载。
 * 属性设为不可枚举，JSON 序列化与对象展开都不会把 dataURL 带进去。
 */
export function attachLazyImages(question: Question): void {
  const target = toRaw(question)
  for (const field of QUESTION_IMAGE_FIELDS) {
    const ref = target[REF_FIELD[field]]
    if (!ref) continue
    const descriptor = Object.getOwnPropertyDescriptor(target, field)
    if (descriptor?.get) continue
    // 旧数据仍把 dataURL 内联在 image 字段上：先转入缓存再挂 getter
    const inline = (target as unknown as Record<string, unknown>)[field]
    if (typeof inline === 'string' && inline) imageCache[ref] = inline
    delete (target as unknown as Record<string, unknown>)[field]
    Object.defineProperty(target, field, {
      enumerable: false,
      configurable: true,
      get(): string {
        const value = imageCache[ref]
        if (value === undefined) {
          void loadImageRef(ref)
          return ''
        }
        return value
      }
    })
  }
}

/** 确保这些题目的图片已经从 assets 读入内存（导出、识别、克隆草稿前调用） */
export async function ensureQuestionImages(list: Iterable<Question | null | undefined>): Promise<void> {
  const refs = new Set<string>()
  for (const question of list) {
    if (!question) continue
    for (const field of QUESTION_IMAGE_FIELDS) {
      const ref = question[REF_FIELD[field]]
      if (ref) refs.add(ref)
    }
  }
  await Promise.all(Array.from(refs, (ref) => loadImageRef(ref)))
}

/** 题目记录里是否还内联着 dataURL（旧数据迁移判断用） */
export function hasInlineQuestionImage(question: Question): boolean {
  const target = toRaw(question) as unknown as Record<string, unknown>
  return QUESTION_IMAGE_FIELDS.some((field) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, field)
    return !descriptor?.get && isDataUrl(target[field])
  })
}
