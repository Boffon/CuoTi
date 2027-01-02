import { invoke, isTauri } from '@tauri-apps/api/core'
import type { WebdavResponse, WebdavTransport } from './sync/types'

export const DEFAULT_REMOTE_PATH = 'cuoti-sync.json'

/**
 * 同步请求超时。
 *
 * 一次同步要把「含题目图片的完整快照」下载一遍、再上传一遍，几十 MB 很常见；
 * 30 秒对家用宽带上行太紧，默认放宽到 60 秒，并允许在设置里调到 120 秒。
 * 下限 10 秒（防止误填成 0 直接失败），上限 300 秒（再长就没意义了，多半是网络不通）。
 */
export const DEFAULT_SYNC_TIMEOUT_MS = 60_000
export const SYNC_TIMEOUT_MIN_MS = 10_000
export const SYNC_TIMEOUT_MAX_MS = 300_000
/** 设置页提供的三档，够覆盖「局域网 / 家宽 / 跨境云盘」 */
export const SYNC_TIMEOUT_OPTIONS = [30_000, 60_000, 120_000] as const

export function normalizeSyncTimeout(value: unknown): number {
  const raw = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SYNC_TIMEOUT_MS
  return Math.min(SYNC_TIMEOUT_MAX_MS, Math.max(SYNC_TIMEOUT_MIN_MS, Math.round(raw)))
}

export interface NormalizedTarget {
  baseUrl: string
  fileUrl: string
  remotePath: string
}

export class WebdavError extends Error {
  kind:
    | 'config'
    | 'auth'
    | 'forbidden'
    | 'not-found'
    | 'conflict'
    | 'locked'
    | 'space'
    | 'too-large'
    | 'timeout'
    | 'network'
    | 'tls'
    | 'cors'
    | 'server'
    | 'unsupported'
    | 'format'
  status?: number
  constructor(kind: WebdavError['kind'], message: string, status?: number) {
    super(message)
    this.kind = kind
    this.status = status
  }
}

export interface UrlCheck {
  ok: boolean
  /** 规范化后的地址；ok=false 时为空 */
  normalized: string
  /** 阻断性错误 */
  error?: string
  /** 不阻断但要提示（如明文 http） */
  warning?: string
}

/**
 * 地址校验与规范化：
 * 1. 去空格、去末尾斜杠
 * 2. 没写协议时补 https://
 * 3. 必须是 http(s)，且不能带 query / fragment / 内嵌账号密码
 * 4. host 必须存在
 */
export function checkWebdavUrl(input: string): UrlCheck {
  const raw = (input ?? '').trim()
  if (!raw) return { ok: false, normalized: '', error: '请填写 WebDAV 服务器地址' }
  if (/\s/.test(raw)) return { ok: false, normalized: '', error: '地址中不能包含空格' }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) ? raw : `https://${raw}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    return { ok: false, normalized: '', error: '地址格式不正确，示例：https://dav.example.com/dav/cuoti' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, normalized: '', error: '只支持 http:// 或 https:// 地址' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, normalized: '', error: '请不要把账号密码写进地址，改用下方的用户名 / 密码' }
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, normalized: '', error: '地址不要带 ? 或 # 参数' }
  }
  if (!parsed.hostname) return { ok: false, normalized: '', error: '地址缺少服务器域名' }

  const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '')
  return {
    ok: true,
    normalized: normalized || parsed.origin,
    warning:
      parsed.protocol === 'http:'
        ? '当前使用明文 http，密码与题目数据会在网络中裸传，建议换成 https'
        : undefined
  }
}

/** 远端文件名只允许简单字符，避免路径穿越与编码问题 */
export function checkRemotePath(input: string): { ok: boolean; path: string; error?: string } {
  const raw = (input ?? '').trim() || DEFAULT_REMOTE_PATH
  if (raw.startsWith('/')) return { ok: false, path: raw, error: '文件名不要以 / 开头（目录已在上面地址里）' }
  if (raw.split('/').includes('..')) return { ok: false, path: raw, error: '文件名不能包含 ..' }
  if (!/^[\w.\-\u4e00-\u9fa5/]+$/.test(raw)) {
    return { ok: false, path: raw, error: '文件名只支持字母、数字、中文、点、下划线和短横线' }
  }
  return { ok: true, path: raw }
}

export function normalizeTarget(url: string, remotePath: string): NormalizedTarget {
  const check = checkWebdavUrl(url)
  if (!check.ok) throw new WebdavError('config', check.error ?? '地址不正确')
  const file = checkRemotePath(remotePath)
  if (!file.ok) throw new WebdavError('config', file.error ?? '文件名不正确')
  const encoded = file.path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return { baseUrl: check.normalized, fileUrl: `${check.normalized}/${encoded}`, remotePath: file.path }
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToText(base64: string): string {
  if (!base64) return ''
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

export function authHeader(username: string, password: string): string {
  return `Basic ${utf8ToBase64(`${username}:${password}`)}`
}

function mapStatus(status: number): WebdavError | null {
  if (status >= 200 && status < 300) return null
  if (status === 401) return new WebdavError('auth', '认证失败：用户名或密码不正确（部分网盘需要用「应用密码」）', status)
  if (status === 403) return new WebdavError('forbidden', '服务器拒绝访问：账号可能没有该目录的读写权限', status)
  if (status === 404) return new WebdavError('not-found', '远端路径不存在：请确认目录已在服务器上创建', status)
  if (status === 405 || status === 501) {
    return new WebdavError('unsupported', '服务器不支持该 WebDAV 操作，可能是普通网盘或未开启 WebDAV', status)
  }
  if (status === 409) return new WebdavError('conflict', '远端目录结构冲突：目标目录可能不存在', status)
  if (status === 412) return new WebdavError('conflict', '远端文件已被其他设备改动', status)
  if (status === 423) return new WebdavError('locked', '远端文件被锁定，请稍后重试', status)
  if (status === 413) {
    return new WebdavError('too-large', '上传内容过大，被服务器拒绝（HTTP 413）：服务端限制了单次上传大小', status)
  }
  if (status === 507) return new WebdavError('space', '远端存储空间不足', status)
  if (status === 429) return new WebdavError('server', '请求过于频繁，被服务器限流，请稍后再试', status)
  if (status >= 500) return new WebdavError('server', `服务器内部错误（HTTP ${status}）`, status)
  return new WebdavError('server', `请求失败（HTTP ${status}）`, status)
}

/** 桌面端走 Rust（不受 CORS 限制）；浏览器开发模式退化为 fetch */
export function createTransport(options: { insecure?: boolean; timeoutMs?: number } = {}): WebdavTransport {
  const fallbackTimeout = normalizeSyncTimeout(options.timeoutMs)
  if (isTauri()) {
    return {
      async request(request): Promise<WebdavResponse> {
        const timeoutMs = normalizeSyncTimeout(request.timeoutMs ?? fallbackTimeout)
        try {
          const reply = await invoke<{
            status: number
            headers: [string, string][]
            bodyBase64: string
            elapsedMs: number
          }>('webdav_request', {
            request: {
              method: request.method,
              url: request.url,
              headers: Object.entries(request.headers ?? {}).map(([name, value]) => [name, value]),
              bodyBase64: request.body ? utf8ToBase64(request.body) : null,
              timeoutMs,
              insecure: !!options.insecure
            }
          })
          const headers: Record<string, string> = {}
          for (const [name, value] of reply.headers) headers[name.toLowerCase()] = value
          return { status: reply.status, headers, body: base64ToText(reply.bodyBase64) }
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          const [code, message] = text.split('|')
          if (code === 'timeout') {
            throw new WebdavError('timeout', `连接超时（${Math.round(timeoutMs / 1000)} 秒）：服务器没有响应`)
          }
          if (code === 'too-large') {
            throw new WebdavError('too-large', message || '同步内容过大，超出单次上传上限')
          }
          if (code === 'connect') throw new WebdavError('network', message || '无法连接到服务器：检查地址、端口与网络')
          if (code === 'redirect') throw new WebdavError('network', '服务器重定向次数过多，请直接填写最终地址')
          if (message) throw new WebdavError('network', message)
          throw new WebdavError('network', text || '网络请求失败')
        }
      }
    }
  }

  return {
    async request(request) {
      const timeoutMs = normalizeSyncTimeout(request.timeoutMs ?? fallbackTimeout)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetch(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body,
          signal: controller.signal,
          credentials: 'omit',
          mode: 'cors'
        })
        const headers: Record<string, string> = {}
        response.headers.forEach((value, name) => {
          headers[name.toLowerCase()] = value
        })
        return { status: response.status, headers, body: await response.text() }
      } catch (error) {
        const err = error as Error
        if (err.name === 'AbortError') {
          throw new WebdavError('timeout', `连接超时（${Math.round(timeoutMs / 1000)} 秒）：服务器没有响应`)
        }
        throw new WebdavError('cors', '浏览器模式无法直连 WebDAV（跨域限制），请使用桌面版同步')
      } finally {
        clearTimeout(timer)
      }
    }
  }
}

/** 把响应状态码转成可抛出的错误；2xx 返回 null */
export function assertOk(response: WebdavResponse, action: string): void {
  const error = mapStatus(response.status)
  if (!error) return
  error.message = `${action}失败：${error.message}`
  throw error
}

export function describeWebdavError(error: unknown): { title: string; hint: string } {
  if (error instanceof WebdavError) {
    const map: Record<WebdavError['kind'], string> = {
      config: '请检查服务器地址、用户名与密码后重试',
      auth: '确认账号密码正确；坚果云、Nextcloud 等通常需要单独生成「应用密码」，而不是登录密码',
      forbidden: '在网盘里给该账号开放这个目录的读写权限，或换一个有权限的目录',
      'not-found': '先在网盘里新建这个目录（同步只写文件，不会自动建目录），再回到这里同步',
      conflict: '可能是另一台设备刚同步过，稍等片刻再点一次同步即可',
      locked: '文件被其他程序占用，稍后重试',
      space: '清理网盘空间，或换一个容量更充足的目录',
      'too-large':
        '本次上传的内容超过服务端允许的大小：可调大网盘或反向代理的单次上传上限（如 nginx 的 client_max_body_size、Nextcloud 上传限制），或压缩 / 减少题库里的图片后再同步',
      timeout: '先在浏览器或 curl 里打开同一地址确认能通；题库较大时把设置里的「请求超时」调到 120 秒，或换稳定网络（有线/近路由）重试',
      network: '确认地址能在外网访问；若服务器用自签名证书，可勾选「忽略证书校验」',
      tls: '证书不被信任，可在高级选项里勾选「忽略证书校验」后重试',
      cors: '浏览器预览版受跨域限制，安装桌面版即可正常同步',
      server: '服务器端异常，稍后重试；若持续失败请查看网盘服务状态',
      unsupported: '确认服务端已开启 WebDAV（群晖：套件中心安装 WebDAV Server）',
      format: '按提示先确认「快照文件名」与地址（可能指到了目录或网页）；若文件确实被改写/上传中断，确认本地数据完整后点「用本地覆盖云端」重建，想先留底可把远端文件改名备份再同步'
    }
    return { title: error.message, hint: map[error.kind] }
  }
  const text = error instanceof Error ? error.message : String(error)
  return { title: text || '同步失败', hint: '稍后重试；若持续失败，请检查服务器地址与网络' }
}
