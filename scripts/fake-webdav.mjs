/**
 * 本地假 WebDAV 服务器：用于在没有真实网盘的情况下验证同步流程与错误分支。
 *
 *   node scripts/fake-webdav.mjs 5178
 *
 * 认证：teacher / app-pass（仅 /dav/ok 校验，其余路径故意不校验，方便单独测状态码）
 * 分支：
 *   /dav/ok          正常读写
 *   /dav/unauthorized 一律 401
 *   /dav/missing      目录不存在（PROPFIND 404）
 *   /dav/locked       PUT 返回 423
 *   /dav/toobig       PUT 返回 413（模拟「服务器拒绝过大的上传」）
 *   /dav/html         不支持 WebDAV（405）
 *   /dav/conflict     第一次 PUT 返回 412，模拟并发写
 *   /dav/slow         所有请求延迟 2 秒（配合短超时测超时）
 *   /dav/down         500
 *   /dav/dirfile      GET 返回 207 + 目录列表（模拟「路径指到了目录」）
 *   /dav/webpage      GET 返回 200 text/html（模拟「指到了网页/登录页」）
 *   /dav/emptyfile    GET 返回 200 空文件（模拟「上传中断留下空文件」）
 *   /dav/truncated    GET 返回 200 半截 JSON（模拟「上传被截断」）
 *   /dav/bomfile      GET 返回 200 带 BOM 的合法快照（模拟「记事本另存」）
 *   /dav/gzipfile     GET 返回 gzip 压缩的快照（模拟「反代压缩响应」）
 *   /dav/slowget      PROPFIND 正常、GET 延迟 2 秒（测拉取超时）
 * 观测：GET /__state 查看已存文件与 PUT 计数；POST /__reset 清空。
 */
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'

const port = Number(process.argv[2] || 5178)
const files = new Map()
let conflictHits = 0
/** 统计 PUT 次数：用来验证「云端已一致时跳过上传」 */
let putHits = 0

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'OPTIONS, PROPFIND, GET, PUT, HEAD, DELETE',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Depth, If-Match, If-None-Match, X-Test',
  'Access-Control-Expose-Headers': 'ETag',
  'Access-Control-Max-Age': '600'
}


/** 最小可用快照：用于 BOM / gzip 分支，内容合法但没有数据 */
function minimalSnapshot() {
  return {
    format: 'cuoti-sync',
    version: 1,
    deviceId: 'dev-zip',
    createdAt: '2026-01-01T00:00:00.000Z',
    counts: {},
    students: [],
    knowledge: [],
    papers: [],
    questions: [],
    sessions: [],
    attempts: [],
    settings: null
  }
}

function send(res, status, body = '', headers = {}) {
  res.writeHead(status, { ...CORS, ...headers })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

function branchOf(url) {
  const path = new URL(url, 'http://local').pathname
  const parts = path.split('/').filter(Boolean)
  return { path, area: parts[1] ?? '', name: parts.slice(2).join('/') }
}

const server = createServer(async (req, res) => {
  const { path, area, name } = branchOf(req.url ?? '/')

  if (path === '/__state') {
    return send(
      res,
      200,
      JSON.stringify({ putHits, files: [...files.entries()] }, null, 1),
      { 'Content-Type': 'application/json' }
    )
  }
  if (path === '/__reset') {
    files.clear()
    conflictHits = 0
    putHits = 0
    return send(res, 200, 'ok')
  }
  if (req.method === 'OPTIONS') return send(res, 204)

  if (area === 'unauthorized') return send(res, 401, 'unauthorized', { 'WWW-Authenticate': 'Basic realm="dav"' })
  if (area === 'down') return send(res, 500, 'boom')
  if (area === 'html') return send(res, 405, 'not webdav')
  if (area === 'missing') return send(res, 404, 'no such collection')
  if (area === 'locked') return send(res, 423, 'locked')

  if (area === 'slowget' && req.method === 'GET') {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    return send(res, 200, JSON.stringify(minimalSnapshot()), { 'Content-Type': 'application/json' })
  }

  if (area === 'slow') {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    return send(res, 207, '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>', { 'Content-Type': 'application/xml' })
  }

  // /dav/ok：校验 Basic 认证
  if (area === 'ok' || area === 'conflict') {
    const expected = `Basic ${Buffer.from('teacher:app-pass').toString('base64')}`
    if (req.headers.authorization !== expected) {
      return send(res, 401, 'bad credentials', { 'WWW-Authenticate': 'Basic realm="dav"' })
    }
  }

  const key = path

  if (req.method === 'PROPFIND') {
    return send(res, 207, '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>', {
      'Content-Type': 'application/xml'
    })
  }

  if (req.method === 'GET') {
    if (area === 'dirfile') {
      return send(res, 207, '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/dirfile/</d:href></d:response></d:multistatus>', {
        'Content-Type': 'application/xml'
      })
    }
    if (area === 'webpage') {
      return send(res, 200, '<!doctype html><html><body>登录页</body></html>', { 'Content-Type': 'text/html' })
    }
    if (area === 'emptyfile') return send(res, 200, '', { 'Content-Type': 'application/json' })
    if (area === 'truncated') {
      const full = '{"format":"cuoti-sync","version":1,"deviceId":"broken","students":[{"uid":"s-1","name":"半截"'
      return send(res, 200, full, { 'Content-Type': 'application/json' })
    }
    if (area === 'bomfile') {
      const body = JSON.stringify(minimalSnapshot())
      return send(res, 200, '\uFEFF' + body, { 'Content-Type': 'application/json' })
    }
    if (area === 'gzipfile') {
      const body = gzipSync(Buffer.from(JSON.stringify(minimalSnapshot()), 'utf8'))
      return send(res, 200, body, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
    }
    const entry = files.get(key)
    if (!entry) return send(res, 404, 'not found')
    return send(res, 200, entry.body, { ETag: entry.etag, 'Content-Type': 'application/json' })
  }

  if (req.method === 'PUT') {
    const body = await readBody(req)
    if (area === 'toobig') return send(res, 413, 'payload too large')
    // 只对快照文件本身模拟并发写冲突（图片资源 PUT 不带前置条件，不会撞 412）
    if (area === 'conflict' && conflictHits === 0 && name === 'cuoti-sync.json') {
      conflictHits += 1
      return send(res, 412, 'precondition failed')
    }
    const current = files.get(key)
    if (req.headers['if-match'] && current && req.headers['if-match'] !== current.etag) {
      return send(res, 412, 'etag mismatch')
    }
    if (req.headers['if-none-match'] === '*' && current) {
      return send(res, 412, 'already exists')
    }
    putHits += 1
    const etag = `"v${(current?.version ?? 0) + 1}-${body.length}"`
    files.set(key, { body: body.toString('utf8'), etag, version: (current?.version ?? 0) + 1, bytes: body.length })
    return send(res, 201, '', { ETag: etag })
  }

  if (req.method === 'DELETE') {
    files.delete(key)
    return send(res, 204)
  }

  return send(res, 405, `unsupported method ${req.method}`)
})

server.listen(port, '127.0.0.1', () => {
  console.log(`fake webdav on http://127.0.0.1:${port}/dav/ok (teacher / app-pass)`)
})
