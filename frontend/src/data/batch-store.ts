import { reactive } from 'vue'

/**
 * 批次撤回任务的持久化存储。
 *
 * 任务与业务记录分开存放：业务记录仍在 build-trace-desk:entries 里，
 * 任务快照（冻结的受理范围、逐条结果、事件日志）放在独立的 localStorage key，
 * 刷新、关掉重开浏览器、撤回途中离开签名页，都能把原批次原样找回来继续处理。
 */
export type BatchItemStatus = 'pending' | 'succeeded' | 'failed' | 'skipped'

export type BatchJobState = 'running' | 'paused' | 'completed' | 'failed'

export type BatchItem = {
  id: number
  /** 发起批次时该记录的状态快照，用于区分「后来被改动过」的情况 */
  statusAtStart: string
  status: BatchItemStatus
  message: string
  /** 实际撤回成功的时刻（ISO 字符串），未撤回为 null */
  withdrawnAt: string | null
}

export type BatchEvent = {
  at: string
  kind: 'created' | 'resumed' | 'paused' | 'item-succeeded' | 'item-failed' | 'completed' | 'failed'
  message: string
}

export type BatchJob = {
  jobId: string
  moduleKey: string
  action: string
  state: BatchJobState
  /** 发起时刻冻结的受理范围：只含这一批选中的记录 id，之后可见行怎么变都不影响 */
  itemIds: number[]
  items: BatchItem[]
  events: BatchEvent[]
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

const BATCH_STORAGE_KEY = 'build-trace-desk:batch-jobs'
const MAX_FINISHED_PER_MODULE = 20

function readJobs(): Record<string, BatchJob[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {}
  const raw = window.localStorage.getItem(BATCH_STORAGE_KEY)
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, BatchJob[]>
  } catch {
    return {}
  }
}

// 模块 key -> 任务列表（进行中的在前，已结束的按更新时间倒序保留最近若干条）
export const batchState = reactive<Record<string, BatchJob[]>>(readJobs())

let writeTimer: ReturnType<typeof setTimeout> | null = null

function scheduleWrite(): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  if (writeTimer !== null) return
  writeTimer = setTimeout(flushBatchJobs, 0)
}

export function flushBatchJobs(): void {
  if (writeTimer !== null) {
    clearTimeout(writeTimer)
    writeTimer = null
  }
  if (typeof window === 'undefined' || !window.localStorage) return
  window.localStorage.setItem(BATCH_STORAGE_KEY, JSON.stringify(batchState))
}

function indexOfJob(moduleKey: string, jobId: string): number {
  return (batchState[moduleKey] ?? []).findIndex((job) => job.jobId === jobId)
}

export function listJobs(moduleKey: string): BatchJob[] {
  return batchState[moduleKey] ?? []
}

export function getJob(moduleKey: string, jobId: string): BatchJob | undefined {
  return listJobs(moduleKey).find((job) => job.jobId === jobId)
}

export function activeJob(moduleKey: string): BatchJob | undefined {
  return listJobs(moduleKey).find((job) => job.state === 'running' || job.state === 'paused')
}

export function upsertJob(moduleKey: string, job: BatchJob): void {
  const list = [...(batchState[moduleKey] ?? [])]
  const index = list.findIndex((item) => item.jobId === job.jobId)
  if (index >= 0) {
    list[index] = job
  } else {
    list.unshift(job)
  }
  // 进行中的任务始终保留；已结束的只保留最近 MAX_FINISHED_PER_MODULE 条，
  // 失败（部分失败）任务优先于完成任务保留，方便审查员事后查回失败状态。
  const active = list.filter((job) => job.state === 'running' || job.state === 'paused')
  const finished = list
    .filter((job) => job.state !== 'running' && job.state !== 'paused')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const kept: BatchJob[] = [...active]
  for (const job of finished) {
    if (kept.filter((item) => item.state !== 'running' && item.state !== 'paused').length >= MAX_FINISHED_PER_MODULE) break
    kept.push(job)
  }
  batchState[moduleKey] = kept
  scheduleWrite()
}

export function removeJob(moduleKey: string, jobId: string): void {
  const index = indexOfJob(moduleKey, jobId)
  if (index < 0) return
  const list = [...(batchState[moduleKey] ?? [])]
  list.splice(index, 1)
  batchState[moduleKey] = list
  scheduleWrite()
}

export function appendEvent(job: BatchJob, kind: BatchEvent['kind'], message: string): void {
  job.events.push({ at: new Date().toISOString(), kind, message })
  job.updatedAt = new Date().toISOString()
}

export function nowStamp(): string {
  return new Date().toISOString()
}

// 另一个标签页里发起/推进/恢复任务时，本页同步任务快照。
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== BATCH_STORAGE_KEY || !event.newValue) return
    try {
      const next = JSON.parse(event.newValue) as Record<string, BatchJob[]>
      for (const key of Object.keys(batchState)) delete batchState[key]
      Object.assign(batchState, next)
    } catch {
      /* 解析失败保留本页快照 */
    }
  })
}
