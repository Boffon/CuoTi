import type { Question } from '../types'
import { hasContentDoc } from './layout'

type AnswerLike = Pick<Question, 'answer' | 'answerBlocks' | 'answerImage' | 'answerImageRef'>

/**
 * 是否已有可用答案：文字、结构化块、答案原图三者任一存在即可。
 * 图片题（未识别）只有 answerImage，也应当被视为「有答案」，否则界面会误报缺失。
 */
export function hasAnswerContent(question: AnswerLike | null | undefined): boolean {
  if (!question) return false
  return !!question.answer?.trim() || !!question.answerBlocks?.length || !!question.answerImage || !!question.answerImageRef
}

/** 图片题：没有可排版的题目文档，展示与导出都按原图处理 */
export function isImageQuestion(question: Pick<Question, 'content'> | null | undefined): boolean {
  return !hasContentDoc(question?.content)
}

/**
 * 答案只有图片、没有文字或结构化块。
 * 这类题直接整图展示答案，不依赖任何识别结果。
 */
export function isImageOnlyAnswer(question: AnswerLike | null | undefined): boolean {
  if (!question) return false
  return (!!question.answerImage || !!question.answerImageRef) && !question.answer?.trim() && !question.answerBlocks?.length
}

/** 答案来源说明，用于界面提示 */
export function answerSourceLabel(question: AnswerLike | null | undefined): string {
  if (isImageOnlyAnswer(question)) return '答案图片 · 原图展示'
  if (question?.answerBlocks?.length) return '答案已结构化'
  if (question?.answer?.trim()) return '答案文字'
  return '尚无答案'
}
