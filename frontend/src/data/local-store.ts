import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'build-trace-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

// ===== 合并写入 =====
// 旧实现每处理一条记录都全量序列化一次 localStorage，300 条批次会阻塞主线程。
// 这里把同一轮任务循环里的多次落盘合并成一次写入：saveRows 只更新内存并排队，
// 由微任务统一 flush，期间浏览器仍可响应用户切换模块、滚动等交互。
const pendingWrites = new Map<string, EntryRow[]>()
let flushScheduled = false
let flushTimer: ReturnType<typeof setTimeout> | null = null

function scheduleFlush(): void {
  if (flushScheduled) return
  flushScheduled = true
  // 微任务先兜住同一调用栈内的连续写入；再挂一个定时器保证最终落盘。
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(flushNow)
  }
  flushTimer = setTimeout(flushNow, 0)
}

export function flushNow(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (pendingWrites.size === 0 || cache === null) {
    flushScheduled = false
    return
  }
  const writes = new Map(pendingWrites)
  pendingWrites.clear()
  flushScheduled = false
  if (typeof window === 'undefined' || !window.localStorage) return
  // 重新读取磁盘上的最新快照，与本标签页的排队写入按 key 合并，
  // 避免覆盖另一个窗口在此期间写入的其它模块数据。
  let disk: Record<string, EntryRow[]> = {}
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (raw) {
    try {
      disk = JSON.parse(raw) as Record<string, EntryRow[]>
    } catch {
      disk = {}
    }
  }
  const merged: Record<string, EntryRow[]> = { ...disk, ...cache, ...Object.fromEntries(writes) }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged))
}

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  pendingWrites.set(key, rows)
  scheduleFlush()
}

// 在一批内存变更完成后主动落盘（批次任务每个分块结束时调用），
// 保证撤回途中关掉标签页时，已实际撤回的记录都已持久化。
export function persist(): void {
  flushNow()
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  flushNow()
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

// ===== 变更订阅 =====
// 批次任务在后台分块推进时，签名列表页（甚至其它模块页）靠订阅拿到变更通知，
// 回到列表页即可看到逐条变化的状态，而不必手动刷新。
type StoreListener = (key: string) => void
const listeners = new Set<StoreListener>()

export function subscribe(listener: StoreListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function notifyChange(key: string): void {
  for (const listener of listeners) {
    try {
      listener(key)
    } catch {
      /* 单个订阅者异常不影响其它订阅者 */
    }
  }
}

// 其它窗口（例如第二个标签页里完成新签名验证）写入 localStorage 时，
// 丢弃本页内存缓存并通知视图重读，保证撤回资格与证据状态跨窗口一致。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return
    try {
      cache = JSON.parse(event.newValue) as Record<string, EntryRow[]>
      pendingWrites.clear()
    } catch {
      cache = null
    }
    notifyChange('*')
  })
}
