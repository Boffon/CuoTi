import { invoke, isTauri } from '@tauri-apps/api/core'
import type { AiSettings } from '../types'
import { getPrompt } from './prompts'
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

interface AiHttpResult {
  status: number
  body: string
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true
  }
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
}

/**
 * 规范化 Base URL（兼容本地模型常见填法）：
 * - 漏写协议头的本地地址（localhost:11434 / 127.0.0.1:1234）自动补 http://
 * - 误粘了完整端点（.../chat/completions 或 .../models）自动裁掉后缀
 * - 本地地址未写路径（如 http://localhost:11434）自动补 /v1
 */
export function normalizeAiBaseUrl(raw: string): string {
  let text = raw.trim()
  if (!text) return ''
  if (!/^https?:\/\//i.test(text)) {
    const looksLocal = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\])/i.test(text)
    text = `${looksLocal ? 'http' : 'https'}://${text}`
  }
  text = text.replace(/\/+$/, '')
  text = text.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '')
  try {
    const parsed = new URL(text)
    if (isLocalHostname(parsed.hostname) && (parsed.pathname === '' || parsed.pathname === '/')) {
      return `${parsed.origin}/v1`
    }
  } catch {
    /* 交给后续请求校验 */
  }
  return text.replace(/\/+$/, '')
}

/**
 * 统一 AI HTTP 通道：
 * - 桌面端（Tauri）走 Rust `ai_request`：绕过 WebView 的 CORS 限制，且本机/局域网地址自动绕过系统代理
 * - 浏览器开发模式回退为 fetch
 */
async function requestAiHttp(input: {
  method: 'GET' | 'POST'
  url: string
  headers: Record<string, string>
  body?: string
  timeoutMs: number
}): Promise<AiHttpResult> {
  if (isTauri()) {
    try {
      const reply = await invoke<{ status: number; body: string; elapsedMs: number }>('ai_request', {
        request: {
          method: input.method,
          url: input.url,
          headers: Object.entries(input.headers),
          body: input.body ?? null,
          timeoutMs: input.timeoutMs
        }
      })
      return { status: reply.status, body: reply.body }
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      const sep = raw.indexOf('|')
      const code = sep > 0 ? raw.slice(0, sep) : ''
      const detail = sep > 0 ? raw.slice(sep + 1) : raw
      if (code === 'timeout') {
        throw new Error(`AI 接口响应超时（${Math.round(input.timeoutMs / 1000)} 秒），本地模型首次加载或识图较慢时可在设置里调大超时`)
      }
      if (code === 'connect') {
        throw new Error(
          `${detail || '无法连接 AI 接口'}：请确认模型服务已启动、端口正确（如 Ollama 默认 11434，LM Studio 默认 1234）`
        )
      }
      throw new Error(detail || '无法连接 AI 接口')
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs)
  try {
    const response = await fetch(input.url, {
      method: input.method,
      headers: input.headers,
      body: input.body,
      signal: controller.signal
    })
    return { status: response.status, body: await response.text() }
  } catch (error) {
    if ((error as Error).name === 'AbortError') {
      throw new Error(`AI 接口响应超时（${Math.round(input.timeoutMs / 1000)} 秒），请稍后重试`)
    }
    if ((error as Error).message.includes('Failed to fetch')) {
      throw new Error('无法连接 AI 接口：可能是服务未启动、地址错误或浏览器跨域限制（桌面版会自动绕过跨域与代理）')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 去掉推理模型泄露到正文里的思考过程，只留下最终答复：
 * - 成对的 <think>…</think> / <thinking> / <reasoning> / <thought> / <analysis> 标签整块；
 * - 未闭合的开标签（推理被截断或模型漏写闭合标签时常见）：从该标签到结尾都视为思考过程；
 * - 散落的闭合标签。
 * 这些内容属于模型内部推理，不应展示给用户，也不能当作最终答案返回。
 */
export function stripReasoning(raw: string): string {
  const tags = 'think|thinking|thought|reasoning|analysis'
  let text = raw ?? ''
  text = text.replace(new RegExp(`<(${tags})>[\\s\\S]*?<\\/\\1>`, 'gi'), '')
  text = text.replace(new RegExp(`<(${tags})>[\\s\\S]*$`, 'gi'), '')
  text = text.replace(new RegExp(`<\\/(${tags})>`, 'gi'), '')
  return text.trim()
}

/** 通用对话请求，content 支持纯文本或 OpenAI 多模态数组（文字 + 图片） */
export async function chat(config: AiSettings, messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
  const baseUrl = normalizeAiBaseUrl(config.baseUrl)
  if (!baseUrl) throw new Error('尚未填写接口地址（Base URL），请在「设置 → AI 辅助接口」补充')
  const apiKey = (config.apiKey ?? '').trim()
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

  const response = await requestAiHttp({
    method: 'POST',
    url: `${baseUrl}/chat/completions`,
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(config.extraHeaders ?? {})
    },
    body: JSON.stringify({
      model: modelName,
      messages,
      temperature: options.temperature ?? config.temperature,
      max_tokens: maxTokens,
      stream: false
    }),
    timeoutMs
  })

  if (response.status < 200 || response.status >= 300) {
    const detail = response.body || ''
    if (response.status === 401) {
      throw new Error(
        apiKey
          ? 'API 密钥无效（401），请检查密钥是否正确'
          : '当前接口需要 API 密钥（401），请在「设置」中填写密钥'
      )
    }
    if (response.status === 429) throw new Error('调用频率或额度受限（429），请稍后再试')
    // 模型 ID 写错/不存在时，别被下面「不支持图片输入」的分支误判成视觉能力问题
    const modelTrouble =
      (response.status === 400 || response.status === 404 || response.status === 422) &&
      /model/i.test(detail) &&
      /(not\s*(?:exist|found|supported)|does\s+not\s+exist|invalid|unknown|no\s+such)/i.test(detail)
    if (modelTrouble) {
      throw new Error(
        `模型不可用（${response.status}）：请检查模型名是否与服务端一致，可先点「拉取列表」查看可用模型。${detail.slice(0, 120)}`
      )
    }
    if (response.status === 404) {
      throw new Error(`接口路径不存在（404）：请检查 Base URL 是否以 /v1 结尾（当前请求：${baseUrl}/chat/completions）`)
    }
    if (usesVision && (response.status === 400 || response.status === 415 || response.status === 422)) {
      throw new Error(
        `当前模型可能不支持图片输入（${response.status}），请在「设置」中填写支持识图的视觉模型。${detail.slice(0, 120)}`
      )
    }
    throw new Error(`AI 接口返回 ${response.status}：${detail.slice(0, 160)}`)
  }

  let data: any
  try {
    data = JSON.parse(response.body)
  } catch {
    throw new Error(`AI 接口返回的不是合法 JSON：${response.body.slice(0, 120)}`)
  }
  const msg = data?.choices?.[0]?.message
  const raw = msg?.content
  let content =
    typeof raw === 'string'
      ? raw
      : Array.isArray(raw)
        ? raw.map((part: any) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
        : ''
  // 推理模型（DeepSeek-R1 / QwQ / Qwen3 等）会把思考过程写进正文标签或 reasoning_content：
  // 无论哪种形式都只取最终答复，思考内容一律不返回、不展示
  const cleaned = stripReasoning(content)
  if (cleaned) return cleaned
  const reasoning = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content.trim() : typeof msg?.reasoning === 'string' ? msg.reasoning.trim() : ''
  if (reasoning) {
    throw new Error('模型只返回了思考过程，没有给出最终回答；请稍后重试，或在「设置」中换用非推理模型')
  }
  throw new Error('AI 接口未返回内容')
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
        content: getPrompt('recommendKnowledge')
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
        content: getPrompt('analyzeQuestion')
      },
      { role: 'user', content: questionPrompt(question.subject, question.grade, question.text, question.answer) }
    ],
    { maxTokens: 800 }
  )
  return normalizeNumberedList(stripFence(content))
}

/** 测试 AI 接口连通性（maxTokens 留足余量，兼容本地推理模型） */
export async function testConnection(config: AiSettings): Promise<string> {
  return await chat(config, [{ role: 'user', content: '请回复“连接成功”四个字。' }], { maxTokens: 256 })
}

/**
 * 拉取服务商的模型列表（OpenAI 兼容的 GET /models）。
 * 硅基流动或本地 Ollama / LM Studio 都可直接读回模型名供下拉选择。
 */
export async function listModels(
  config: AiSettings
): Promise<{ id: string; label: string; vision: boolean }[]> {
  const baseUrl = normalizeAiBaseUrl(config.baseUrl)
  if (!baseUrl) throw new Error('请先填写接口地址（Base URL）')
  const apiKey = (config.apiKey ?? '').trim()
  const response = await requestAiHttp({
    method: 'GET',
    url: `${baseUrl}/models`,
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(config.extraHeaders ?? {})
    },
    timeoutMs: 20000
  })
  if (response.status < 200 || response.status >= 300) {
    if (response.status === 401) {
      throw new Error(apiKey ? 'API 密钥无效（401）' : '当前接口需要 API 密钥（401），请先填写密钥')
    }
    if (response.status === 404) {
      throw new Error(`拉取模型列表失败（404）：请检查 Base URL 是否以 /v1 结尾（当前请求：${baseUrl}/models）`)
    }
    throw new Error(`拉取模型列表失败：${response.status}`)
  }
  let data: any
  try {
    data = JSON.parse(response.body)
  } catch {
    throw new Error(`模型列表返回的不是合法 JSON：${response.body.slice(0, 120)}`)
  }
  const rows: any[] = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : []
  return rows
    .map((row) => {
      const id = String(row?.id ?? row?.name ?? '').trim()
      return {
        id,
        label: id,
        vision: /vl|vision|omni|gpt-4o|multimodal|llava|minicpm-v|gemma3|internvl|pixtral/i.test(id)
      }
    })
    .filter((row) => row.id)
    .sort((a, b) => a.id.localeCompare(b.id))
}
