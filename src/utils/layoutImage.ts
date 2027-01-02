import type { Question, Region } from '../types'
import { canvasToDataUrl, composeDataUrls, cropCanvas } from './image'
import { getPaperSource } from './source'
import { ensureQuestionImages } from './questionImages'

/** 区域截图的目标渲染宽度：越大越清晰，2400 已能保住小下标与分数线 */
const REGION_RENDER_WIDTH = 2400

function assertRegion(region: Region): void {
  const bad = (value: number) => !Number.isFinite(value) || value < 0
  if (bad(region.x) || bad(region.y) || !(region.w > 0) || !(region.h > 0)) {
    throw new Error('区域坐标无效，请回到「题目切割」重新框选')
  }
  if (region.x + region.w > 1.001 || region.y + region.h > 1.001) {
    throw new Error('区域超出页面边界，请重新框选')
  }
}

/**
 * 按试卷与区域高分辨率渲染并裁剪成原图。
 * 与 buildRegionsImage 的区别：失败时抛出可读原因，不做静默兜底。
 * 「仅存答案图」必须知道到底拿不到图的原因（原始文件丢了 / 坐标坏了 / 渲染失败），
 * 否则用户只会看到一个不说明缘由的失败提示。
 */
export async function cropRegionsImage(paperId: number, regions: Region[]): Promise<string> {
  if (!paperId) throw new Error('该区域没有关联试卷，无法还原原图')
  if (!regions.length) throw new Error('没有可裁剪的区域')
  regions.forEach(assertRegion)
  let source
  try {
    source = await getPaperSource(paperId)
  } catch (error) {
    throw new Error(`读取原始试卷失败：${(error as Error).message || '文件可能已被移动或删除'}`)
  }
  const ordered = [...regions].sort((a, b) => a.page - b.page || a.y - b.y)
  const pageCanvases = new Map<number, HTMLCanvasElement>()
  const parts: string[] = []
  for (const region of ordered) {
    if (!Number.isFinite(region.page) || region.page < 1 || region.page > source.pageCount) {
      throw new Error(`区域页码（第 ${region.page} 页）超出试卷范围（共 ${source.pageCount} 页）`)
    }
    let canvas = pageCanvases.get(region.page)
    if (!canvas) {
      canvas = await source.renderPage(region.page, REGION_RENDER_WIDTH)
      if (!canvas.width || !canvas.height) throw new Error(`第 ${region.page} 页渲染结果为空`)
      pageCanvases.set(region.page, canvas)
    }
    const cropped = cropCanvas(canvas, region)
    if (cropped.width < 2 || cropped.height < 2) throw new Error('裁剪结果过小，请重新框选')
    parts.push(canvasToDataUrl(cropped, 0.95))
  }
  const image = parts.length === 1 ? parts[0] : await composeDataUrls(parts, 14, 2200)
  if (!image) throw new Error('裁剪结果为空，请重新框选')
  return image
}

/** 按试卷与区域重新高分辨率渲染截图，失败时返回空字符串 */
export async function buildRegionsImage(paperId: number, regions: Region[]): Promise<string> {
  try {
    return await cropRegionsImage(paperId, regions)
  } catch {
    return ''
  }
}

/** 识别时重新按高分辨率渲染题目区域，避免小下标、分数线丢失 */
export async function buildLayoutImage(question: Question): Promise<string> {
  await ensureQuestionImages([question])
  if (!question.paper_id || !question.regions.length) return question.image
  const image = await buildRegionsImage(question.paper_id, question.regions)
  return image || question.image
}
