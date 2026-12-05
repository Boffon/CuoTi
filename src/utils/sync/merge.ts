import type { SyncBaseline, SyncConflict, SyncMutations, SyncPlan, SyncReport, SyncRow, SyncSnapshot, SyncStore } from './types'
import { SYNC_STORES, SYNC_STORE_LABELS } from './types'
import { SETTINGS_UID, countsOf, emptySnapshot, hashesOf } from './snapshot'
import { hashValue } from './stable'

/** 冲突/删除提示里给人看的名字 */
function labelOf(store: SyncStore, row: SyncRow): string {
  const text = (value: unknown, max: number): string => {
    const str = typeof value === 'string' ? value.trim() : ''
    return str.length > max ? `${str.slice(0, max)}…` : str
  }
  switch (store) {
    case 'students':
      return text(row.name, 12) || `学员 ${text(row.uid, 8)}`
    case 'papers':
      return text(row.title, 16) || `试卷 ${text(row.uid, 8)}`
    case 'questions':
      return text(row.text, 16) || `错题 ${text(row.uid, 8)}`
    case 'knowledge':
      return text(row.name, 12) || `知识点 ${text(row.uid, 8)}`
    case 'sessions':
      return text(row.title, 16) || `练习 ${text(row.uid, 8)}`
    default:
      return text(row.created_at, 16) || `作答 ${text(row.uid, 8)}`
  }
}

function emptyReport(): SyncReport {
  const bucket = (): Record<string, number> => Object.fromEntries(SYNC_STORES.map((store) => [store, 0]))
  return { added: bucket(), updated: bucket(), deleted: bucket(), conflicts: [], orphanRefs: 0 }
}

/** 去掉指向不存在对象的引用，保证推上去的快照自洽、两端哈希可收敛 */
function pruneOrphans(snapshot: SyncSnapshot): number {
  let removed = 0
  const uids = new Set<string>()
  const collect = (rows: SyncRow[]): Set<string> => new Set(rows.map((row) => row.uid))
  const students = collect(snapshot.students)
  const papers = collect(snapshot.papers)
  const knowledge = collect(snapshot.knowledge)
  const questions = collect(snapshot.questions)
  const sessions = collect(snapshot.sessions)
  void uids

  const drop = (row: SyncRow, field: string, valid: Set<string>): void => {
    const value = row[field]
    if (typeof value === 'string' && value && !valid.has(value)) {
      row[field] = null
      removed += 1
    }
  }

  for (const row of snapshot.knowledge) drop(row, 'parentUid', knowledge)
  for (const row of snapshot.papers) drop(row, 'studentUid', students)
  for (const row of snapshot.questions) {
    drop(row, 'paperUid', papers)
    drop(row, 'studentUid', students)
    if (row.source && typeof row.source === 'object') {
      drop(row.source as SyncRow, 'sourcePaperUid', papers)
    }
  }
  for (const row of snapshot.sessions) {
    drop(row, 'studentUid', students)
    const list = Array.isArray(row.questionUids) ? (row.questionUids as (string | null)[]) : []
    const kept = list.filter((uid) => typeof uid === 'string' && questions.has(uid))
    if (kept.length !== list.length) {
      row.questionUids = kept
      removed += list.length - kept.length
    }
  }
  for (const row of snapshot.attempts) {
    drop(row, 'studentUid', students)
    drop(row, 'questionUid', questions)
  }
  // 会话没了的作答直接丢弃（与本机「删除练习」的语义一致）
  const before = snapshot.attempts.length
  snapshot.attempts = snapshot.attempts.filter((row) => {
    const sessionUid = row.sessionUid
    return typeof sessionUid === 'string' && sessions.has(sessionUid)
  })
  removed += before - snapshot.attempts.length
  return removed
}

/**
 * 三方合并：基线（上次同步后的哈希）+ 本地 + 远端。
 *
 * 判定表（单行）：
 *   本地改 远端没改 → 留本地（下次推上去）
 *   本地没改 远端改 → 用远端
 *   两边都改       → 冲突，默认留本地，记入报告
 *   远端删 本地没改 → 本地也删（把删除传播过来）
 *   远端删 本地改过 → 冲突，保留本地（不让远端把正在用的数据删掉）
 *   本地删 远端没改 → 保持删除，推送时自然消失
 *   本地删 远端改过 → 冲突，恢复远端（远端有更新的版本）
 */
export function planMerge(
  remote: SyncSnapshot,
  local: SyncSnapshot,
  baseline: SyncBaseline | null,
  options: { overwriteRemote?: boolean } = {}
): SyncPlan {
  if (options.overwriteRemote) {
    const merged = emptySnapshot(local.deviceId)
    Object.assign(merged, local, { createdAt: new Date().toISOString() })
    merged.counts = countsOf(merged)
    return {
      merged,
      mutations: { upserts: [], deletes: [], settings: merged.settings },
      report: emptyReport()
    }
  }

  const base = baseline?.hashes ?? {}
  const localHashes = hashesOf(local)
  const remoteHashes = hashesOf(remote)
  const report = emptyReport()
  const conflicts: SyncConflict[] = []

  const merged = emptySnapshot(local.deviceId)
  merged.createdAt = new Date().toISOString()
  const mutations: SyncMutations = { upserts: [], deletes: [], settings: null }

  for (const store of SYNC_STORES) {
    const lmap = new Map(local[store].map((row) => [row.uid, row]))
    const rmap = new Map(remote[store].map((row) => [row.uid, row]))
    const uids = new Set<string>([...lmap.keys(), ...rmap.keys(), ...Object.keys(base[store] ?? {})])
    const kept: SyncRow[] = []

    for (const uid of uids) {
      const localRow = lmap.get(uid)
      const remoteRow = rmap.get(uid)
      const baseHash = base[store]?.[uid]

      if (localRow && remoteRow) {
        const localChanged = localHashes[store][uid] !== baseHash
        const remoteChanged = remoteHashes[store][uid] !== baseHash
        if (!localChanged && !remoteChanged) {
          kept.push(localRow)
          continue
        }
        if (remoteChanged && !localChanged) {
          kept.push(remoteRow)
          mutations.upserts.push({ store, row: remoteRow })
          report.updated[store] += 1
          continue
        }
        if (localChanged && !remoteChanged) {
          kept.push(localRow)
          continue
        }
        // 两边都改过：内容一样视为已收敛，否则本地优先
        if (localHashes[store][uid] === remoteHashes[store][uid]) {
          kept.push(localRow)
          continue
        }
        kept.push(localRow)
        conflicts.push({ store, uid, label: labelOf(store, localRow), resolution: 'local-wins' })
        continue
      }

      if (localRow && !remoteRow) {
        if (baseHash == null) {
          // 只有本地有、从未同步过：留给本次推送
          kept.push(localRow)
          continue
        }
        if (localHashes[store][uid] === baseHash) {
          // 远端删了、本地没动 → 跟随删除
          mutations.deletes.push({ store, uid })
          report.deleted[store] += 1
          continue
        }
        // 本地改过、远端删了 → 保留本地（避免丢正在用的数据）
        kept.push(localRow)
        conflicts.push({ store, uid, label: labelOf(store, localRow), resolution: 'local-wins' })
        continue
      }

      if (!localRow && remoteRow) {
        if (baseHash == null) {
          kept.push(remoteRow)
          mutations.upserts.push({ store, row: remoteRow })
          report.added[store] += 1
          continue
        }
        if (remoteHashes[store][uid] === baseHash) {
          // 本地删了、远端没动：保持删除，不复活
          continue
        }
        // 本地删了、远端改过 → 恢复远端
        kept.push(remoteRow)
        mutations.upserts.push({ store, row: remoteRow })
        report.added[store] += 1
        conflicts.push({ store, uid, label: labelOf(store, remoteRow), resolution: 'remote-wins' })
        continue
      }

      // 两边都没有：若基线里还有，说明双方都删了，直接丢掉
    }

    merged[store] = kept
  }

  // 设置项整体作为一个「行」参与同样的三方判断
  const localHash = local.settings ? localHashes.settings[SETTINGS_UID] : undefined
  const remoteHash = remote.settings ? remoteHashes.settings[SETTINGS_UID] : undefined
  const baseHash = base.settings?.[SETTINGS_UID]
  if (local.settings && remote.settings) {
    const localChanged = localHash !== baseHash
    const remoteChanged = remoteHash !== baseHash
    if (remoteChanged && !localChanged) {
      merged.settings = remote.settings
      mutations.settings = remote.settings
    } else if (localChanged && remoteChanged && localHash !== remoteHash) {
      merged.settings = local.settings
      conflicts.push({ store: 'settings', uid: SETTINGS_UID, label: '复习节奏', resolution: 'local-wins' })
    } else {
      merged.settings = local.settings
      mutations.settings = local.settings
    }
  } else if (local.settings) {
    merged.settings = local.settings
    mutations.settings = local.settings
  } else if (remote.settings) {
    merged.settings = remote.settings
    mutations.settings = remote.settings
  }

  report.conflicts = conflicts
  report.orphanRefs = pruneOrphans(merged)
  merged.counts = countsOf(merged)
  // 排序与哈希无关，但让快照稳定按创建时间排列，diff 更好读
  for (const store of SYNC_STORES) {
    merged[store].sort((a, b) => String(a.created_at ?? a.started_at ?? '').localeCompare(String(b.created_at ?? b.started_at ?? '')))
  }
  merged.counts = countsOf(merged)

  return { merged, mutations, report }
}

/** 仅用于日志/提示：把报告压成一句话 */
export function describeReport(report: SyncReport): string {
  const sum = (bucket: Record<string, number>): number => Object.values(bucket).reduce((acc, n) => acc + n, 0)
  const parts = [
    sum(report.added) ? `新增 ${sum(report.added)}` : '',
    sum(report.updated) ? `更新 ${sum(report.updated)}` : '',
    sum(report.deleted) ? `删除 ${sum(report.deleted)}` : '',
    report.conflicts.length ? `冲突 ${report.conflicts.length}` : ''
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : '两端已一致'
}

export { SYNC_STORE_LABELS, hashValue }
