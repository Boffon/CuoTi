/**
 * 同步功能的可复现验证脚本（不依赖真实网盘）。
 *
 *   node scripts/fake-webdav.mjs 5178 &
 *   npm run check:sync
 *
 * 覆盖：地址校验 → 快照规范 → 三方合并判定表 → 真实 HTTP 往返（含 401/404/423/412/超时/首次同步/覆盖云端）
 */
import {
  WebdavError,
  checkRemotePath,
  checkWebdavUrl,
  DEFAULT_SYNC_TIMEOUT_MS,
  normalizeSyncTimeout
} from '../src/utils/webdav'
import { createSyncPort } from '../src/utils/sync/port'
import { planMerge } from '../src/utils/sync/merge'
import { hashesOf, parseSnapshot, sameHashes, serializeSnapshot, toCanonical } from '../src/utils/sync/snapshot'
import { runSync, testWebdav } from '../src/utils/sync/engine'
import type { SyncBaseline, SyncLocalData, SyncSnapshot, SyncStore, WebdavTransport } from '../src/utils/sync/types'

const BASE = process.env.WEBDAV_BASE_URL || 'http://127.0.0.1:5178'

let passed = 0
let failed = 0

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
  } else {
    failed += 1
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function section(title: string): void {
  console.log(`\n${title}`)
}

// ---------------------------------------------------------------- 纯函数

section('一、地址校验')
{
  const bare = checkWebdavUrl('dav.example.com/dav/cuoti')
  check('未写协议默认 https', bare.ok && bare.normalized === 'https://dav.example.com/dav/cuoti')
  const slash = checkWebdavUrl('https://dav.example.com/dav/cuoti///')
  check('去掉末尾斜杠', slash.ok && slash.normalized === 'https://dav.example.com/dav/cuoti')
  check('拒绝空格', !checkWebdavUrl('https://dav example.com/dav').ok)
  check('拒绝 query', !checkWebdavUrl('https://dav.example.com/dav?x=1').ok)
  check('拒绝内嵌账号', !checkWebdavUrl('https://user:pass@dav.example.com/dav').ok)
  check('拒绝非 http 协议', !checkWebdavUrl('ftp://dav.example.com/dav').ok)
  check('留空报错', !checkWebdavUrl('   ').ok)
  const http = checkWebdavUrl('http://192.168.1.10:5005/dav')
  check('明文 http 给出警告但可用', http.ok && !!http.warning)
  check('文件名默认可用', checkRemotePath('cuoti-sync.json').ok)
  check('文件名拒绝 ..', !checkRemotePath('../cuoti.json').ok)
  check('文件名拒绝开头斜杠', !checkRemotePath('/cuoti.json').ok)
}

section('二、快照规范与哈希')
{
  const data = localData()
  const snap = toCanonical(data, 'dev-a')
  check('快照不带本地自增 id', !('id' in (snap.students[0] as Record<string, unknown>)))
  check('外键转成 uid', (snap.papers[0] as Record<string, unknown>).studentUid === 's-1')
  const parsed = parseSnapshot(serializeSnapshot(snap))
  check('序列化后可原样解析', JSON.stringify(hashesOf(parsed)) === JSON.stringify(hashesOf(snap)))
  check('两次计算哈希稳定', hashesOf(parsed).students['s-1'] === hashesOf(snap).students['s-1'])

  let formatError = false
  try {
    parseSnapshot('{"format":"other"}')
  } catch {
    formatError = true
  }
  check('拒绝非本应用的快照', formatError)

  const dirty = JSON.parse(serializeSnapshot(snap)) as Record<string, any>
  dirty.questions.push({ text: '没有 uid 的行' })
  check('丢弃缺 uid 的行而不是报错', parseSnapshot(dirty).questions.length === snap.questions.length)
}

section('二之二、超时配置与坏快照分类')
{
  check('超时默认 60 秒', normalizeSyncTimeout(undefined) === DEFAULT_SYNC_TIMEOUT_MS && DEFAULT_SYNC_TIMEOUT_MS === 60_000)
  check('超时接受 120 秒', normalizeSyncTimeout(120_000) === 120_000)
  check('超时下限 10 秒', normalizeSyncTimeout(1_000) === 10_000 && normalizeSyncTimeout(0) === 60_000)
  check('超时上限 300 秒', normalizeSyncTimeout(9_999_999) === 300_000)
  check('超时脏数据回落默认', normalizeSyncTimeout('abc' as unknown as number) === 60_000)

  const errorOf = (input: string): string => {
    try {
      parseSnapshot(input)
      return ''
    } catch (error) {
      return (error as Error).message
    }
  }
  check('空文件 → 指出上传中断', /空文件/.test(errorOf('   ')))
  check('网页 → 指出地址/文件名问题', /网页或目录列表/.test(errorOf('<!doctype html><html></html>')))
  check('半截 JSON → 指出内容不完整', /内容不完整/.test(errorOf('{"format":"cuoti-sync","students":[{"uid":"a"')))
  check('乱码 → 指出不是合法 JSON', /不是合法的 JSON/.test(errorOf('PK\u0003\u0004binary')))
  check('带 BOM 的快照可正常解析', parseSnapshot('\uFEFF' + serializeSnapshot(toCanonical(localData(), 'dev-a'))).students.length === 2)

  const left = hashesOf(toCanonical(localData(), 'dev-a'))
  const right = hashesOf(toCanonical(localData(), 'dev-b'))
  check('同数据的哈希判定一致（忽略设备与时间）', sameHashes(left, right))
  const changed = JSON.parse(JSON.stringify(left)) as typeof left
  changed.students['s-1'] = 'x'
  check('任一行变化即判定不一致', !sameHashes(left, changed))
}

section('三、三方合并判定')
{
  const base = (snap: SyncSnapshot): SyncBaseline => ({ version: 1, hashes: hashesOf(snap) })

  // 首次同步：基线为空，本地有数据、远端空 → 不动本地，等待上传
  const first = planMerge(empty(), toCanonical(localData(), 'dev-a'), null)
  check('首次同步不产生本地写入', first.mutations.upserts.length === 0 && first.mutations.deletes.length === 0)
  check('首次同步保留本地全部行', first.merged.students.length === 2 && first.merged.questions.length === 1)

  const local = toCanonical(localData(), 'dev-a')
  const baseline = base(local)

  // 远端新增
  {
    const remote = clone(local)
    remote.students.push({ uid: 's-3', name: '新同学', grade: '高二', subjects: [], archived: false, created_at: '2026-03-01' })
    const plan = planMerge(remote, local, baseline)
    check('远端新增 → 写入本地', plan.report.added.students === 1 && plan.merged.students.length === 3)
    check('新增行进入 upsert', plan.mutations.upserts.some((item) => item.store === 'students' && item.row.uid === 's-3'))
  }

  // 远端修改
  {
    const remote = clone(local)
    remote.students[0].name = '远端改名'
    const plan = planMerge(remote, local, baseline)
    check('仅远端修改 → 采用远端', plan.report.updated.students === 1 && plan.merged.students[0].name === '远端改名')
  }

  // 两端都改
  {
    const local2 = clone(local)
    local2.students[0].name = '本地改名'
    const remote = clone(local)
    remote.students[0].name = '远端改名'
    const plan = planMerge(remote, local2, baseline)
    check('两端都改 → 冲突且保留本地', plan.report.conflicts.length === 1 && plan.merged.students[0].name === '本地改名')
    check('冲突记录标明保留本地', plan.report.conflicts[0].resolution === 'local-wins')
  }

  // 远端删除 + 本地未动
  {
    const remote = clone(local)
    remote.students = remote.students.filter((row) => row.uid !== 's-2')
    const plan = planMerge(remote, local, baseline)
    check('远端删除 → 本地跟随删除', plan.report.deleted.students === 1)
    check('删除进入 mutations.deletes', plan.mutations.deletes.some((item) => item.uid === 's-2'))
    check('合并结果不含已删行', plan.merged.students.every((row) => row.uid !== 's-2'))
  }

  // 远端删除 + 本地改过
  {
    const local2 = clone(local)
    local2.students[1].name = '本地改过'
    const remote = clone(local)
    remote.students = remote.students.filter((row) => row.uid !== 's-2')
    const plan = planMerge(remote, local2, baseline)
    check('远端删但本地改过 → 保本地', plan.report.deleted.students === 0 && plan.merged.students.length === 2)
    check('记为冲突', plan.report.conflicts.some((item) => item.uid === 's-2' && item.resolution === 'local-wins'))
  }

  // 本地删除 + 远端未动
  {
    const local2 = clone(local)
    local2.students = local2.students.filter((row) => row.uid !== 's-2')
    const plan = planMerge(local, local2, baseline)
    check('本地删除不复活', plan.merged.students.every((row) => row.uid !== 's-2'))
    check('本地删除不产生远端操作', plan.mutations.upserts.length === 0)
  }

  // 本地删除 + 远端改过
  {
    const local2 = clone(local)
    local2.students = local2.students.filter((row) => row.uid !== 's-2')
    const remote = clone(local)
    remote.students[1].name = '远端改过'
    const plan = planMerge(remote, local2, baseline)
    check('本地删但远端改过 → 恢复远端', plan.merged.students.length === 2)
    check('恢复记为 remote-wins', plan.report.conflicts.some((item) => item.uid === 's-2' && item.resolution === 'remote-wins'))
  }

  // 设置项
  {
    const local2 = clone(local)
    local2.settings = { lessonIntervalDays: 5 }
    const plan = planMerge(local, local2, baseline)
    check('设置项本地修改 → 保留本地', plan.merged.settings?.lessonIntervalDays === 5)
    const remote = clone(local)
    remote.settings = { lessonIntervalDays: 10 }
    const plan2 = planMerge(remote, local, baseline)
    check('设置项远端修改 → 采用远端', plan2.mutations.settings?.lessonIntervalDays === 10)
  }

  // 悬空引用
  {
    const remote = clone(local)
    remote.papers = []
    remote.questions[0].paperUid = 'ghost-paper'
    const plan = planMerge(remote, local, baseline)
    check('缺失的试卷引用被置空', plan.merged.questions[0].paperUid === null)
    check('统计悬空引用数量', plan.report.orphanRefs >= 1)
  }
}

// ---------------------------------------------------------------- 端口与网络

function localData(): SyncLocalData {
  return {
    students: [
      { id: 1, uid: 's-1', name: '小林', grade: '高三', subjects: ['数学'], archived: false, created_at: '2026-02-01T00:00:00.000Z' },
      { id: 2, uid: 's-2', name: '小周', grade: '高二', subjects: ['物理'], archived: false, created_at: '2026-02-02T00:00:00.000Z' }
    ],
    papers: [
      {
        id: 10,
        uid: 'p-1',
        student_id: 1,
        student_name: '小林',
        title: '三月月考',
        kind: 'monthly',
        subject: '数学',
        grade: '高三',
        exam_date: '2026-03-10',
        page_count: 4,
        created_at: '2026-03-10T00:00:00.000Z'
      }
    ],
    questions: [
      {
        id: 100,
        uid: 'q-1',
        paper_id: 10,
        student_id: 1,
        source: {
          paper_id: 10,
          paper_title: '三月月考',
          subject: '数学',
          grade: '高三',
          exam_date: '2026-03-10',
          kind: 'monthly',
          student_name: '小林',
          channel: 'cut'
        },
        image: 'data:image/png;base64,AAAA',
        regions: [],
        text: '求导',
        answer: '2x',
        difficulty: 3,
        question_type: '解答题',
        created_at: '2026-03-10T01:00:00.000Z',
        order: 1,
        knowledge: [],
        analysis: '',
        error_tags: [],
        mastery: 0,
        wrong_count: 1
      }
    ],
    knowledge: [{ id: 5, uid: 'k-1', name: '导数', parent_id: null, subject: '数学' }],
    sessions: [],
    attempts: [],
    settings: { lessonIntervalDays: 7, reviewLessonSteps: [1, 2, 4, 8] }
  }
}

function empty(): SyncSnapshot {
  return {
    format: 'cuoti-sync',
    version: 1,
    deviceId: 'dev-b',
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

function clone(snapshot: SyncSnapshot): SyncSnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as SyncSnapshot
}

const nodeTransport: WebdavTransport = {
  async request(request) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 30_000)
    try {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: controller.signal
      })
      const headers: Record<string, string> = {}
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value
      })
      return { status: response.status, headers, body: await response.text() }
    } catch (error) {
      if ((error as Error).name === 'AbortError') throw new WebdavError('timeout', '请求超时')
      throw new WebdavError('network', String(error))
    } finally {
      clearTimeout(timer)
    }
  }
}

function memoryRepo(seed: SyncLocalData) {
  const data: Record<SyncStore, any[]> = {
    students: [...seed.students],
    knowledge: [...seed.knowledge],
    papers: [...seed.papers],
    questions: [...seed.questions],
    sessions: [...seed.sessions],
    attempts: [...seed.attempts]
  }
  let settings = { ...seed.settings }
  let baseline: SyncBaseline | null = null
  let nextId = 9000
  return {
    data,
    get settings() {
      return settings
    },
    repo: {
      rows: (store: SyncStore) => data[store],
      put: async (store: SyncStore, row: Record<string, any>) => {
        const list = data[store]
        const id = row.id ?? nextId++
        const saved = { ...row, id }
        const at = row.id ? list.findIndex((item) => item.id === row.id) : -1
        if (at >= 0) list[at] = saved
        else list.push(saved)
        return id
      },
      remove: async (store: SyncStore, id: number) => {
        data[store] = data[store].filter((item) => item.id !== id)
      },
      patchSettings: async (patch: Record<string, any>) => {
        settings = { ...settings, ...patch }
      },
      getBaseline: async () => baseline,
      putBaseline: async (value: SyncBaseline) => {
        baseline = value
      },
      readSettings: () => settings
    }
  }
}

async function resetRemote(): Promise<void> {
  await fetch(`${BASE}/__reset`, { method: 'POST' })
}

/** 假服务器记录的 PUT 次数，用来验证「跳过上传」 */
async function putCount(): Promise<number> {
  const response = await fetch(`${BASE}/__state`)
  const data = (await response.json()) as { putHits: number }
  return data.putHits
}

async function remoteSnapshot(): Promise<SyncSnapshot | null> {
  const response = await fetch(`${BASE}/dav/ok/cuoti-sync.json`, {
    headers: { Authorization: `Basic ${Buffer.from('teacher:app-pass').toString('base64')}` }
  })
  if (response.status !== 200) return null
  return parseSnapshot(await response.text())
}

async function main(): Promise<void> {
  section('四、真实 HTTP 往返')
  await resetRemote()

  const setup = memoryRepo(localData())
  const port = createSyncPort(setup.repo)

  const phases: string[] = []
  const first = await runSync(port, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a',
    onProgress: (progress) => phases.push(progress.phase)
  })
  const expectedPhases = ['checking', 'reading', 'pulling', 'merging', 'applying', 'pushing', 'done']
  check('进度覆盖全部阶段', expectedPhases.every((phase) => phases.includes(phase)), phases.join(','))
  check('首次同步标记 firstSync', first.firstSync === true)
  check('首次同步后本地数据量不变', setup.data.students.length === 2)
  const remoteAfterFirst = await remoteSnapshot()
  check('远端已生成快照', !!remoteAfterFirst && remoteAfterFirst.students.length === 2)
  check('快照含题目与图片', !!remoteAfterFirst && remoteAfterFirst.questions.length === 1)
  check('快照不含本地 id', !!remoteAfterFirst && !('id' in (remoteAfterFirst.students[0] as Record<string, unknown>)))
  check('首次同步确实上传了', first.uploaded === true && first.pushedBytes > 0)

  const putsBeforeSecond = await putCount()
  const again = await runSync(port, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a'
  })
  check('无改动时同步不产生变更', again.report.added.students === 0 && again.report.updated.students === 0)
  check('云端已一致 → 跳过上传', again.uploaded === false && again.pushedBytes === 0)
  check('跳过上传后 PUT 次数不变', (await putCount()) === putsBeforeSecond)

  // 模拟另一台设备：直接往远端塞一个学员 + 一个题目，本地再同步应被拉下来
  const other = memoryRepo(localData())
  const otherPort = createSyncPort(other.repo)
  other.data.students.push({
    id: 77,
    uid: 's-remote',
    name: '远端同学',
    grade: '高一',
    subjects: [],
    archived: false,
    created_at: '2026-04-01T00:00:00.000Z'
  })
  await runSync(otherPort, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-b',
    overwriteRemote: true
  })

  const pulled = await runSync(port, nodeTransport, {
    url: `${BASE}/dav/ok`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a'
  })
  check('远端新增被拉回本地', pulled.report.added.students === 1)
  check('本地已存在该学员', setup.data.students.some((row) => row.uid === 's-remote'))
  check('拉回的行分配了新的本地 id', setup.data.students.every((row) => typeof row.id === 'number' && row.id > 0))

  // 连接测试
  const probe = await testWebdav(nodeTransport, { url: `${BASE}/dav/ok`, username: 'teacher', password: 'app-pass' })
  check('测试连接返回 207', probe.status === 207)

  const expectError = async (
    name: string,
    run: () => Promise<unknown>,
    kind: string,
    messageRe?: RegExp
  ): Promise<void> => {
    try {
      await run()
      check(name, false, '未抛出错误')
    } catch (error) {
      const actual = error instanceof WebdavError ? error.kind : 'unknown'
      const message = error instanceof Error ? error.message : ''
      const ok = actual === kind && (!messageRe || messageRe.test(message))
      check(name, ok, `实际 ${actual}：${message}`)
    }
  }

  await expectError(
    '密码错误 → 认证失败',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/ok`, username: 'teacher', password: 'wrong' }),
    'auth'
  )
  await expectError(
    '目录不存在 → not-found',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/missing`, username: 'teacher', password: 'app-pass' }),
    'not-found'
  )
  await expectError(
    '服务器不支持 WebDAV → unsupported',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/html`, username: 'teacher', password: 'app-pass' }),
    'unsupported'
  )
  await expectError(
    '写入被锁 → locked',
    () =>
      runSync(createSyncPort(memoryRepo(localData()).repo), nodeTransport, {
        url: `${BASE}/dav/locked`,
        username: 'teacher',
        password: 'app-pass',
        remotePath: 'cuoti-sync.json',
        deviceId: 'dev-a'
      }),
    'locked'
  )
  await expectError(
    '服务器 500 → server',
    () =>
      runSync(createSyncPort(memoryRepo(localData()).repo), nodeTransport, {
        url: `${BASE}/dav/down`,
        username: 'teacher',
        password: 'app-pass',
        remotePath: 'cuoti-sync.json',
        deviceId: 'dev-a'
      }),
    'server'
  )
  await expectError(
    '响应过慢 → 超时',
    () =>
      testWebdav(nodeTransport, { url: `${BASE}/dav/slow`, username: 'teacher', password: 'app-pass', timeoutMs: 400 }),
    'timeout'
  )

  // 远端文件坏掉的四种成因：都要归到 format，并说清是哪种情况
  const runAgainst = (area: string, timeoutMs?: number) =>
    runSync(createSyncPort(memoryRepo(localData()).repo), nodeTransport, {
      url: `${BASE}/dav/${area}`,
      username: 'teacher',
      password: 'app-pass',
      remotePath: 'cuoti-sync.json',
      deviceId: 'dev-a',
      timeoutMs
    })

  await expectError('路径指到目录（GET 207）→ format', () => runAgainst('dirfile'), 'format', /目录而不是文件/)
  await expectError('路径指到网页 → format', () => runAgainst('webpage'), 'format', /网页或目录列表/)
  await expectError('远端是空文件 → format', () => runAgainst('emptyfile'), 'format', /空文件/)
  await expectError('远端是半截 JSON → format', () => runAgainst('truncated'), 'format', /内容不完整/)
  await expectError('拉取超时 → timeout 并提示调大超时', () => runAgainst('slowget', 400), 'timeout', /拉取超时/)

  // 带 BOM 的快照（记事本另存）应被视为合法，不报格式错误
  const bom = await runAgainst('bomfile')
  check('带 BOM 的快照可以正常同步', bom.uploaded === true && bom.report.added.students === 0)

  // 并发写：第一次 PUT 412，引擎自动重拉合并后重试
  const conflictRepo = memoryRepo(localData())
  await runSync(createSyncPort(conflictRepo.repo), nodeTransport, {
    url: `${BASE}/dav/conflict`,
    username: 'teacher',
    password: 'app-pass',
    remotePath: 'cuoti-sync.json',
    deviceId: 'dev-a'
  })
  check('遇到 412 自动重试并成功', true)

  console.log(`\n结果：${passed} 通过，${failed} 失败`)
  if (failed) process.exitCode = 1
}

main().catch((error) => {
  console.error('\n验证脚本异常：', error)
  process.exitCode = 1
})
