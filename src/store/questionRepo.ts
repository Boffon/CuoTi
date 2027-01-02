import { toRaw } from 'vue'
import { db } from '../db'
import type { Question } from '../types'
import { state } from './state'
import {
  QUESTION_IMAGE_FIELDS,
  attachLazyImages,
  deleteImageAsset,
  imageRefOf,
  isDataUrl,
  newImageRef,
  putImageAsset,
  readImageAsset,
  removeInlineImageField,
  setImageRef,
  type QuestionImageField
} from '../utils/questionImages'

/**
 * 题目落库形态：去掉内存态 dataURL，只保留 imageRef / answerImageRef。
 * 图片在本机 assets 表里，题目记录保持轻量；旧数据由启动迁移逐步搬过去。
 */
/** 是否还有其他题目引用同一个图片资源（旧版快照迁移出来的同一张图可能被多道题共用） */
function isImageAssetInUse(ref: string, excludeId?: number): boolean {
  return state.questions.some(
    (q) => q.id !== excludeId && (imageRefOf(toRaw(q), 'image') === ref || imageRefOf(toRaw(q), 'answerImage') === ref)
  )
}

/** 释放图片资源：仍被其他题目（或本题其他字段）引用时只解除引用、不删数据 */
export async function releaseImageAsset(ref: string, excludeId?: number): Promise<void> {
  if (isImageAssetInUse(ref, excludeId)) return
  await deleteImageAsset(ref)
}

export function plainQuestionForStorage(question: Question): Record<string, unknown> {
  const raw = toRaw(question) as unknown as Record<string, unknown>
  const plain = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>
  for (const field of QUESTION_IMAGE_FIELDS) delete plain[field]
  return plain
}

/** 新建题目：把传入的 dataURL 写入 assets，题目对象挂上惰性图片属性 */
export async function prepareNewQuestion(question: Question): Promise<void> {
  const raw = toRaw(question) as unknown as Record<string, unknown>
  for (const field of QUESTION_IMAGE_FIELDS) {
    const value = raw[field]
    if (!isDataUrl(value)) continue
    const ref = newImageRef(field)
    await putImageAsset(ref, value, field)
    setImageRef(question, field, ref)
    removeInlineImageField(question, field)
  }
  attachLazyImages(question)
}

/**
 * 更新题目：只处理 patch 真正带到的图片字段。
 * - patch 带 dataURL：写入 assets（沿用原 ref 覆盖），清掉内联字段；
 * - patch 明确传空串 / undefined：视为移除图片，删除资源与 ref；
 * - patch 没带该字段：沿用原有 ref；若旧数据仍内联，则顺手搬进 assets。
 */
export async function prepareUpdatedQuestion(
  next: Question,
  existing: Question,
  patch: Partial<Question>
): Promise<void> {
  const rawNext = toRaw(next) as unknown as Record<string, unknown>
  for (const field of QUESTION_IMAGE_FIELDS) {
    const oldRef = imageRefOf(toRaw(existing), field)
    const hasPatch = Object.prototype.hasOwnProperty.call(patch, field)
    if (hasPatch) {
      const value = (patch as Record<string, unknown>)[field]
      if (isDataUrl(value)) {
        if (oldRef && isImageAssetInUse(oldRef, existing.id)) {
          // 图片被其他题目共用（如「设置到其他学员」生成的副本）：内容没变继续共用原资源；
          // 内容变了另存新资源，避免把别的题目的图片一起改掉
          const current = await readImageAsset(oldRef)
          if (current === value) {
            setImageRef(next, field, oldRef)
            removeInlineImageField(next, field)
          } else {
            const ref = newImageRef(field)
            await putImageAsset(ref, value, field)
            setImageRef(next, field, ref)
            removeInlineImageField(next, field)
          }
        } else {
          const ref = oldRef || newImageRef(field)
          await putImageAsset(ref, value, field)
          setImageRef(next, field, ref)
          removeInlineImageField(next, field)
        }
      } else {
        setImageRef(next, field, undefined)
        removeInlineImageField(next, field)
        const stillUsedByNext = QUESTION_IMAGE_FIELDS.some((other) => imageRefOf(next, other) === oldRef)
        if (oldRef && !stillUsedByNext) await releaseImageAsset(oldRef, existing.id)
      }
      continue
    }
    const inline = rawNext[field]
    if (isDataUrl(inline)) {
      const ref = oldRef || newImageRef(field)
      await putImageAsset(ref, inline, field)
      setImageRef(next, field, ref)
      removeInlineImageField(next, field)
    }
  }
  attachLazyImages(next)
}

/** 删除题目时一并清理它的图片资源，避免 assets 里留下无主数据 */
export async function removeQuestionAssets(question: Question): Promise<void> {
  const raw = toRaw(question)
  for (const field of QUESTION_IMAGE_FIELDS) {
    const ref = imageRefOf(raw, field)
    if (ref) await releaseImageAsset(ref, question.id)
  }
}

/**
 * 旧数据迁移：把 questions.doc 里内联的 image / answerImage（dataURL）
 * 搬到 assets 表，题目记录只留 ref，并重写这条记录。
 * 同步写回本地结果后也会调用这里，保证新落库的题目同样是「引用 + 资源」。
 */
export async function migrateInlineQuestionImages(): Promise<number> {
  let migrated = 0
  for (const question of state.questions) {
    let changed = false
    for (const field of QUESTION_IMAGE_FIELDS) {
      const raw = toRaw(question) as unknown as Record<string, unknown>
      const value = raw[field]
      const descriptor = Object.getOwnPropertyDescriptor(raw, field)
      if (descriptor?.get || !isDataUrl(value)) continue
      const ref = imageRefOf(raw as unknown as Question, field) || newImageRef(field)
      try {
        await putImageAsset(ref, value, field)
      } catch {
        // 不是合法 dataURL 的个别旧数据保持原样，不因一张坏图阻断启动
        continue
      }
      setImageRef(question, field, ref)
      removeInlineImageField(question, field)
      changed = true
      migrated += 1
    }
    const raw = toRaw(question)
    const needsGetter = QUESTION_IMAGE_FIELDS.some((field) => {
      const ref = imageRefOf(raw, field)
      return !!ref && !Object.getOwnPropertyDescriptor(raw, field)?.get
    })
    if (needsGetter) attachLazyImages(question)
    if (changed) await db.put('questions', plainQuestionForStorage(question) as unknown as Question)
  }
  return migrated
}

export type { QuestionImageField }
