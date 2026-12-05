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
 *   /dav/html         不支持 WebDAV（405）
 *   /dav/conflict     第一次 PUT 返回 412，模拟并发写
 *   /dav/slow         PROPFIND 延迟 2 秒（配合短超时测超时）
 *   /dav/down         500
 * 观测：GET /__state 查看已存文件；POST /__reset 清空。
 */
import { createServer } from 'node:http'

const port = Number(process.argv[2] || 5178)
const files = new Map()
let conflictHits = 0

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'OPTIONS, PROPFIND, GET, PUT, HEAD, DELETE',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Depth, If-Match, If-None-Match, X-Test',
  'Access-Control-Expose-Headers': 'ETag',
  'Access-Control-Max-Age': '600'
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

  if (path === '/__state') return send(res, 200, JSON.stringify([...files.entries()], null, 1), { 'Content-Type': 'application/json' })
  if (path === '/__reset') {
    files.clear()
    conflictHits = 0
    return send(res, 200, 'ok')
  }
  if (req.method === 'OPTIONS') return send(res, 204)

  if (area === 'unauthorized') return send(res, 401, 'unauthorized', { 'WWW-Authenticate': 'Basic realm="dav"' })
  if (area === 'down') return send(res, 500, 'boom')
  if (area === 'html') return send(res, 405, 'not webdav')
  if (area === 'missing') return send(res, 404, 'no such collection')
  if (area === 'locked') return send(res, 423, 'locked')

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
    const entry = files.get(key)
    if (!entry) return send(res, 404, 'not found')
    return send(res, 200, entry.body, { ETag: entry.etag, 'Content-Type': 'application/json' })
  }

  if (req.method === 'PUT') {
    const body = await readBody(req)
    if (area === 'conflict' && conflictHits === 0) {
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
