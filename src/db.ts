import { invoke, isTauri } from '@tauri-apps/api/core'
import { arrayBufferToBase64, base64ToArrayBuffer } from './utils/base64'
import type {
  AppSettings,
  Attempt,
  KnowledgePoint,
  Paper,
  PracticeSession,
  Question,
  StoredFile,
  Student
} from './types'

const DB_NAME = 'cuoti'
const DB_VERSION = 3
const desktop = isTauri()

/** 桌面版走 SQLite（Rust 侧 records 表），浏览器开发模式走 IndexedDB */
const OBJECT_STORES = ['papers', 'questions', 'knowledge', 'students', 'sessions', 'attempts', 'files', 'assets', 'settings']

let dbPromise: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      for (const name of OBJECT_STORES) {
        if (db.objectStoreNames.contains(name)) continue
        if (name === 'files') {
          db.createObjectStore(name, { keyPath: 'paper_id' })
          continue
        }
        // 题目图片等按名称索引的资源；与桌面端 SQLite 的 assets 表对应
        if (name === 'assets') {
          db.createObjectStore(name, { keyPath: 'name' })
          continue
        }
        if (name === 'settings') {
          db.createObjectStore(name, { keyPath: 'key' })
          continue
        }
        const store = db.createObjectStore(name, { keyPath: 'id', autoIncrement: true })
        if (name === 'questions') store.createIndex('paper_id', 'paper_id', { unique: false })
        if (name === 'questions') store.createIndex('student_id', 'student_id', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

function tx<T>(storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode)
        const request = run(transaction.objectStore(storeName))
        request.onsuccess = () => resolve(request.result as T)
        request.onerror = () => reject(request.error)
      })
  )
}

interface FileRecord {
  paperId: number
  name: string
  data: string
}

export const db = {
  async getAll<T>(storeName: string): Promise<T[]> {
    if (desktop) return invoke<T[]>('store_get_all', { store: storeName })
    return (await tx<T[]>(storeName, 'readonly', (s) => s.getAll() as IDBRequest<T[]>)) ?? []
  },
  async get<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
    if (desktop) {
      const row = await invoke<T | null>('store_get', { store: storeName, key })
      return row ?? undefined
    }
    return await tx<T | undefined>(storeName, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>)
  },
  async put<T>(storeName: string, value: T): Promise<number> {
    if (desktop) return invoke<number>('store_put', { store: storeName, value })
    return await tx<number>(storeName, 'readwrite', (s) => s.put(value) as IDBRequest<number>)
  },
  async remove(storeName: string, key: IDBValidKey): Promise<void> {
    if (desktop) {
      await invoke<void>('store_remove', { store: storeName, key })
      return
    }
    await tx(storeName, 'readwrite', (s) => s.delete(key))
  },
  async clear(storeName: string): Promise<void> {
    if (desktop) {
      // 桌面端 `files` 与 `assets` 都落在 SQLite 的 assets 表里
      await invoke<void>('store_clear', { store: storeName === 'assets' ? 'files' : storeName })
      return
    }
    await tx(storeName, 'readwrite', (s) => s.clear())
  }
}

/** 资源行：图片等二进制内容以 base64 存库，桌面端与浏览器端格式一致 */
export interface AssetRow {
  name: string
  mime: string
  label: string
  /** base64 编码的原始字节 */
  data: string
}

/**
 * 通用资源存取（题目原图 / 答案图等）。
 * 桌面端走 Rust `asset_*` 命令读写 SQLite `assets` 表；浏览器开发模式走 IndexedDB `assets`。
 */
export const assets = {
  async put(row: AssetRow): Promise<void> {
    if (desktop) {
      await invoke<void>('asset_put', {
        name: row.name,
        mime: row.mime,
        label: row.label,
        dataBase64: row.data
      })
      return
    }
    await db.put('assets', row)
  },
  async get(name: string): Promise<AssetRow | undefined> {
    if (desktop) {
      const row = await invoke<AssetRow | null>('asset_get', { name })
      return row ?? undefined
    }
    return db.get<AssetRow>('assets', name)
  },
  async remove(name: string): Promise<void> {
    if (desktop) {
      await invoke<void>('asset_remove', { name })
      return
    }
    await db.remove('assets', name)
  },
  async list(prefix: string): Promise<AssetRow[]> {
    if (desktop) return invoke<AssetRow[]>('asset_list', { prefix })
    const rows = await db.getAll<AssetRow>('assets')
    return rows.filter((row) => row.name.startsWith(prefix))
  }
}

export const repositories = {
  papers: () => db.getAll<Paper>('papers'),
  questions: () => db.getAll<Question>('questions'),
  knowledge: () => db.getAll<KnowledgePoint>('knowledge'),
  students: () => db.getAll<Student>('students'),
  sessions: () => db.getAll<PracticeSession>('sessions'),
  attempts: () => db.getAll<Attempt>('attempts'),
  savedFile: async (paperId: number): Promise<StoredFile | undefined> => {
    if (desktop) {
      const row = await invoke<FileRecord | null>('file_read', { paperId })
      if (!row) return undefined
      return { paper_id: row.paperId, name: row.name, data: base64ToArrayBuffer(row.data) }
    }
    return db.get<StoredFile>('files', paperId)
  },
  saveFile: async (file: StoredFile): Promise<void> => {
    if (desktop) {
      await invoke<void>('file_save', {
        paperId: file.paper_id,
        name: file.name,
        dataBase64: arrayBufferToBase64(file.data)
      })
      return
    }
    await db.put('files', file)
  },
  removeFile: async (paperId: number): Promise<void> => {
    if (desktop) {
      await invoke<void>('file_remove', { paperId })
      return
    }
    await db.remove('files', paperId)
  },
  settings: async (): Promise<AppSettings | undefined> => {
    const row = await db.get<{ key: string; value: AppSettings }>('settings', 'app')
    return row?.value
  },
  saveSettings: (value: AppSettings) => db.put('settings', { key: 'app', value })
}
