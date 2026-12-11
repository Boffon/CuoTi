import type { AiSettings } from '../types'
import { normalizeNumberedList } from './text'

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ChatContentPart[]
}

export interface ChatOptions {
  maxTokens?: number
  timeoutMs?: number
  temperature?: number
  model?: string
}

export const PROVIDER_PRESETS: Record<
  Exclude<AiSettings['provider'], 'custom'>,
  { label: string; baseUrl: string; model: string; visionModel: string; hint: string }
> = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    visionModel: '',
    hint: 'DeepSeek 官方接口，长文本与公式解析稳定，但不支持识图。'
  },
  qwen: {
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    visionModel: 'qwen-vl-max',
    hint: '阿里云百炼，文本与识图模型分开填写。'
  },
  siliconflow: {
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: '',
    visionModel: '',
    hint: '模型名需填完整 ID（如 deepseek-ai/DeepSeek-V3）；识图请选带 VL 的模型。可点「拉取模型列表」直接选。'
  }
}

/** 通用对话请求，content 支持纯文本或 OpenAI 多模态数组（文字 + 图片） */
export async function chat(config: AiSettings, messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
  if (!config.apiKey) throw new Error('尚未配置 API 密钥，请先在「设置」中填写 AI 接口信息')
  if (!config.baseUrl.trim()) throw new Error('尚未填写接口地址（Base URL），请在「设置 → AI 辅助接口」补充')
  const baseUrl = config.baseUrl.replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? config.timeoutMs ?? 45000
  const maxTokens = options.maxTokens ?? config.maxTokens ?? 1024
  const usesVision = messages.some(
    (message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url')
  )
  // 模型名可能是空串（只配了视觉模型/只配了对话模型）：本地先拦，别把空 model 发给服务商换回一句 400
  const modelName = (options.model || (usesVision && config.visionModel ? config.visionModel : config.model) || '').trim()
  if (!modelName) {
    throw new Error(
      usesVision
        ? '没有可用的识图模型：请在「设置 → AI 辅助接口」填写「视觉模型」，或填一个本身支持图片的对话模型'
        : '没有填写对话模型：请在「设置 → AI 辅助接口」填写「模型」。只填视觉模型也能识别题目，但知识点推荐、题目理解、学情报告必须有这里的文本模型'
    )
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
        ...(config.extraHeaders ?? {})
      },
      body: JSON.stringify({
        model: modelName,
        messages,
        temperature: options.temperature ?? config.temperature,
        max_tokens: maxTokens,
        stream: false
      }),
      signal: controller.signal
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      if (response.status === 401) throw new Error('API 密钥无效（401），请检查密钥是否正确')
      if (response.status === 429) throw new Error('调用频率或额度受限（429），请稍后再试')
      // 模型 ID 写错/不存在时，别被下面「不支持图片输入」的分支误判成视觉能力问题
      const modelTrouble =
        (response.status === 400 || response.status === 404 || response.status === 422) &&
        /model/i.test(detail) &&
        /(not\s*(?:exist|found|supported)|does\s+not\s+exist|invalid|unknown|no\s+such)/i.test(detail)
      if (modelTrouble) {
        throw new Error(
          `模型不可用（${response.status}）：请检查模型 ID 是否写全，例如硅基流动要填 deepseek-ai/DeepSeek-OCR 这类完整名称。${detail.slice(0, 120)}`
        )
      }
      if (usesVision && (response.status === 400 || response.status === 415 || response.status === 422)) {
        throw new Error(
          `当前模型可能不支持图片输入（${response.status}），请在「设置」中填写支持识图的视觉模型。${detail.slice(0, 120)}`
        )
      }
      throw new Error(`AI 接口返回 ${response.status}：${detail.slice(0, 160)}`)
    }
    const data = await response.json()
    const raw = data?.choices?.[0]?.message?.content
    const content =
      typeof raw === 'string'
        ? raw
        : Array.isArray(raw)
          ? raw.map((part: any) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
          : ''
    if (!content.trim()) throw new Error('AI 接口未返回内容')
    return content.trim()
  } catch (error) {
    if ((error as Error).name === 'AbortError') {
      throw new Error(`AI 接口响应超时（${Math.round(timeoutMs / 1000)} 秒），请稍后重试`)
    }
    if ((error as Error).message.includes('Failed to fetch')) {
      throw new Error('无法连接 AI 接口：可能是网络不可达或浏览器跨域限制。桌面版（Tauri）中调用不受此限制')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function stripFence(text: string): string {
  return text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
}

function questionPrompt(subject: string, grade: string, text: string, answerHint?: string): string {
  return [
    subject || grade ? `试卷信息：${[subject, grade].filter(Boolean).join(' / ')}` : '',
    '题目内容：',
    text.slice(0, 4000),
    answerHint ? `\n参考答案（如有）：${answerHint}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/** AI 推荐知识点，返回知识点名称数组 */
export async function recommendKnowledge(
  config: AiSettings,
  question: { text: string; subject: string; grade: string },
  existingNames: string[]
): Promise<string[]> {
  const content = await chat(
    config,
    [
      {
        role: 'system',
        content:
          '你是一位中小学教研专家。请依据题目内容推荐 2-4 个最贴切的知识点。优先使用候选知识点列表中的名称；若确实没有合适的，可补充简洁的新知识点名称（不超过 10 个字）。只返回 JSON 数组，例如 ["牛顿第二定律","受力分析"]，不要任何解释。'
      },
      {
        role: 'user',
        content: [
          questionPrompt(question.subject, question.grade, question.text),
          existingNames.length ? `候选知识点：${existingNames.slice(0, 80).join('、')}` : ''
        ]
          .filter(Boolean)
          .join('\n')
      }
    ],
    { maxTokens: 600 }
  )
  const cleaned = stripFence(content)
  const match = cleaned.match(/\[[\s\S]*\]/)
  if (match) {
    try {
      const parsed = JSON.parse(match[0])
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x).trim()).filter(Boolean).slice(0, 5)
      }
    } catch {
      /* fallthrough */
    }
  }
  return cleaned
    .split(/[，,、；;\n]/)
    .map((s) => s.replace(/["'[\]{}]/g, '').trim())
    .filter(Boolean)
    .slice(0, 4)
}

/** AI 题目理解：考察模型、应用场景、解题思路 */
export async function analyzeQuestion(config: AiSettings, question: { text: string; subject: string; grade: string; answer: string }): Promise<string> {
  const content = await chat(
    config,
    [
      {
        role: 'system',
        content: [
          '你是一位中小学教研专家。请用简洁中文分析这道题，分三点作答：',
          '（1）考查的核心知识点；',
          '（2）涉及的情境/物理模型或应用场景；',
          '（3）解题的关键思路。',
          '编号必须写成完整的全角括号「（1）（2）（3）」，左右括号都要有，不要写成 1）或 (1 这种缺一半括号的形式，也不要用其他编号样式。',
          '数学公式用 LaTeX：行内用 $...$ 包裹，不要写裸命令。',
          '总字数控制在 250 字以内，不要复述题目原文。'
        ].join('\n')
      },
      { role: 'user', content: questionPrompt(question.subject, question.grade, question.text, question.answer) }
    ],
    { maxTokens: 800 }
  )
  return normalizeNumberedList(stripFence(content))
}

/** 测试 AI 接口连通性 */
export async function testConnection(config: AiSettings): Promise<string> {
  return await chat(config, [{ role: 'user', content: '请回复“连接成功”四个字。' }], { maxTokens: 64 })
}

/**
 * 拉取服务商的模型列表（OpenAI 兼容的 GET /models）。
 * 硅基流动有上百个模型 ID，手填容易出错，这里直接读回来给下拉框。
 */
export async function listModels(
  config: AiSettings
): Promise<{ id: string; label: string; vision: boolean }[]> {
  if (!config.apiKey) throw new Error('请先填写 API 密钥')
  const baseUrl = config.baseUrl.replace(/\/+$/, '')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const response = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${config.apiKey}`, ...(config.extraHeaders ?? {}) },
      signal: controller.signal
    })
    if (!response.ok) {
      if (response.status === 401) throw new Error('API 密钥无效（401）')
      throw new Error(`拉取模型列表失败：${response.status}`)
    }
    const data = await response.json()
    const rows: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : []
    return rows
      .map((row) => {
        const id = String(row?.id ?? '').trim()
        return { id, label: id, vision: /vl|vision|omni|gpt-4o|multimodal/i.test(id) }
      })
      .filter((row) => row.id)
      .sort((a, b) => a.id.localeCompare(b.id))
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw new Error('拉取模型列表超时')
    if ((error as Error).message.includes('Failed to fetch')) throw new Error('无法连接接口，请检查 Base URL 与网络')
    throw error
  } finally {
    clearTimeout(timer)
  }
}
