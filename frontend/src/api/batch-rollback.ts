import {
  activeJob,
  appendEvent,
  batchState,
  flushBatchJobs,
  getJob,
  listJobs,
  nowStamp,
  upsertJob,
  type BatchJob,
  type BatchJobState,
} from '@/data/batch-store'
import { listRows, notifyChange, persist, saveRows } from '@/data/local-store'
import { moduleMeta } from '@/api/local-service'
import type { ActionResult, EntryRow } from '@/data/types'

/**
 * 分块、可恢复的批量撤回服务。
 *
 * 与旧的同步 batchRollback 的区别：
 * 1. 受理范围在发起时冻结为一批显式选中的 id，之后列表怎么筛选、滚动、
 *    别的窗口又确认了多少条新验证，都不会改变这批要处理的记录；
 * 2. 每条撤回只改内存，一个分块结束才合并落盘一次，主线程不再被
 *    几百次全量 localStorage 序列化卡住，工作台能及时刷新进度，审查员
 *    也能随时切到其它模块核对构建产物；
 * 3. 任务快照独立持久化，撤回途中离开页面或部分失败后再打开，只续办
 *    未经实际撤回（非 succeeded 且当前仍可撤回）的记录；
 * 4. 每条实际撤回的记录都带上撤回批次号与撤回时刻，部署核验入口据此
 *    区分「原批已撤回的旧证据」和「随后独立确认的新证据」。
 */

const CHUNK_SIZE = 25
// 分块之间让出主线程的间隔，取一帧左右，既看得见逐条进度又不拖慢整体。
const YIELD_MS = 16

// 会写进数据的「往回走」动作：与 local-service 保持一致，命中即标记异常态。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export type BatchRollbackProgress = {
  jobId: string
  state: BatchJobState
  total: number
  pending: number
  succeeded: number
  failed: number
  skipped: number
  updatedAt: string
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function makeJobId(): string {
  return `RB-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
}

function summarize(job: BatchJob): BatchRollbackProgress {
  return {
    jobId: job.jobId,
    state: job.state,
    total: job.items.length,
    pending: job.items.filter((item) => item.status === 'pending').length,
    succeeded: job.items.filter((item) => item.status === 'succeeded').length,
    failed: job.items.filter((item) => item.status === 'failed').length,
    skipped: job.items.filter((item) => item.status === 'skipped').length,
    updatedAt: job.updatedAt,
  }
}

export function getBatchProgress(moduleKey: string, jobId?: string): BatchRollbackProgress | null {
  const job = jobId ? getJob(moduleKey, jobId) : activeJob(moduleKey) ?? listJobs(moduleKey)[0]
  return job ? summarize(job) : null
}

// 同一模块同一时刻只允许一个进行中的撤回任务，避免两条循环交叉写同一批数据。
function ensureNoActiveJob(moduleKey: string): ActionResult | null {
  const current = activeJob(moduleKey)
  if (current) {
    return {
      ok: false,
      message: `已有进行中的撤回批次 ${current.jobId}，请先暂停或处理完再发起新批次`,
    }
  }
  return null
}

function writeAuditEntry(operation: string, detail: string): void {
  const auditRows = listRows('audit')
  const nextId = Math.max(0, ...auditRows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id: nextId,
    status: '已确认',
    pending: false,
    abnormal: false,
    操作人: '系统',
    操作名称: operation,
    操作时刻: today(),
    稿件标识: '',
    经手编辑: '系统',
    登记日期: today(),
    备注: detail,
  }
  saveRows('audit', [...auditRows, entry])
}

/**
 * 发起一批撤回。ids 是审查员显式勾选的记录，受理范围此刻即冻结。
 */
export function startBatchRollback(moduleKey: string, ids: number[]): ActionResult {
  const meta = moduleMeta(moduleKey)
  const conflict = ensureNoActiveJob(moduleKey)
  if (conflict) return conflict

  const uniqueIds = [...new Set(ids.map((id) => Number(id)))]
  if (uniqueIds.length === 0) {
    return { ok: false, message: '未选择任何记录，受理范围为空' }
  }

  const rows = listRows(moduleKey)
  const rowById = new Map(rows.map((row) => [Number(row.id), row]))
  const items = uniqueIds.map((id) => {
    const row = rowById.get(id)
    return {
      id,
      statusAtStart: row ? String(row.status) : '记录不存在',
      // 只把当前确为「已确认」的记录纳入待办；其余直接标失败并写明原因，
      // 但它们仍留在任务快照里，受理范围不会被偷偷改写。
      status: row && row.status === '已确认' ? ('pending' as const) : ('failed' as const),
      message: row
        ? row.status === '已确认'
          ? ''
          : `发起批次时该记录状态为「${row.status}」，不可撤回`
        : '记录已不存在',
      withdrawnAt: null,
    }
  })

  const job: BatchJob = {
    jobId: makeJobId(),
    moduleKey,
    action: '撤回记录',
    state: 'running',
    itemIds: uniqueIds,
    items,
    events: [],
    createdAt: nowStamp(),
    updatedAt: nowStamp(),
    finishedAt: null,
  }
  appendEvent(job, 'created', `发起撤回批次，冻结受理范围 ${uniqueIds.length} 条`)
  upsertJob(moduleKey, job)
  flushBatchJobs()

  void runLoop(moduleKey, job.jobId)
  return { ok: true, message: `已发起撤回批次 ${job.jobId}，共 ${uniqueIds.length} 条` }
}

export function pauseBatchRollback(moduleKey: string, jobId?: string): ActionResult {
  const job = jobId ? getJob(moduleKey, jobId) : activeJob(moduleKey)
  if (!job) return { ok: false, message: '没有可暂停的撤回批次' }
  if (job.state !== 'running') return { ok: false, message: `批次当前为「${job.state}」，无需暂停` }
  job.state = 'paused'
  appendEvent(job, 'paused', '手动暂停（或离开签名页），已撤回的记录保持已撤回')
  upsertJob(moduleKey, job)
  flushBatchJobs()
  // 立刻把当前分块已完成的内存撤回一并落盘，暂停状态下不丢任何已办结果。
  persist()
  writeAuditEntry('批量撤回暂停', `批次 ${job.jobId}：已撤回 ${summarize(job).succeeded}/${job.items.length} 条`)
  return { ok: true, message: `批次 ${job.jobId} 已暂停` }
}

/**
 * 恢复原批次：只续办未经实际撤回的记录。
 * - succeeded：已经实际撤回，跳过，绝不重复处理；
 * - pending / failed：重新核对当前状态，仍是「已确认」才撤回，
 *   已被其它操作改走的记为失败，后来独立确认的新验证不在 itemIds 里，原样保留。
 */
export function resumeBatchRollback(moduleKey: string, jobId?: string): ActionResult {
  const job = jobId ? getJob(moduleKey, jobId) : activeJob(moduleKey)
  if (!job) return { ok: false, message: '没有可恢复的撤回批次' }
  if (job.state === 'running') return { ok: false, message: '批次正在处理中' }
  if (job.state === 'completed') return { ok: false, message: '该批次已全部撤回完成' }

  const remaining = job.items.filter((item) => item.status !== 'succeeded').length
  job.state = 'running'
  appendEvent(job, 'resumed', `恢复批次，仅续办剩余 ${remaining} 条未经实际撤回的记录`)
  upsertJob(moduleKey, job)
  flushBatchJobs()
  writeAuditEntry('批量撤回恢复', `批次 ${job.jobId}：续办 ${remaining} 条`)

  void runLoop(moduleKey, job.jobId)
  return { ok: true, message: `批次 ${job.jobId} 已恢复，续办 ${remaining} 条` }
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, YIELD_MS))
}

function targetStatusOf(moduleKey: string): string {
  const meta = moduleMeta(moduleKey)
  return meta.actionTargets['撤回记录'] ?? '已撤回'
}

async function runLoop(moduleKey: string, jobId: string): Promise<void> {
  const job = getJob(moduleKey, jobId)
  if (!job || job.state !== 'running') return

  const meta = moduleMeta(moduleKey)
  const target = targetStatusOf(moduleKey)
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const abnormal = NEGATIVE_ACTIONS.some((verb) => '撤回记录'.startsWith(verb))

  let chunkCount = 0
  for (const item of job.items) {
    // 暂停或离开页面后：循环在分块边界退出，已完成的结果都已落盘。
    if (job.state !== 'running') return
    // 幂等：已经实际撤回过的记录不再处理。
    if (item.status === 'succeeded') continue

    const rows = listRows(moduleKey)
    const index = rows.findIndex((row) => Number(row.id) === item.id)
    if (index < 0) {
      item.status = 'failed'
      item.message = '记录已不存在'
      appendEvent(job, 'item-failed', `ID ${item.id}：记录已不存在`)
    } else {
      const current = rows[index]
      if (String(current.status) === target) {
        // 幂等兜底：页面在分块落盘前关闭时，记录可能已撤回而任务项仍是 pending。
        // 恢复时识别为已办，绝不重复撤回，也不会覆盖原撤回凭证。
        item.status = 'succeeded'
        if (!item.withdrawnAt) item.withdrawnAt = String(current['撤回时刻'] ?? nowStamp())
        item.message = `已撤回（批次 ${String(current['撤回批次'] ?? job.jobId)}）`
      } else if (String(current.status) !== '已确认') {
        // 部分失败的真实来源：撤回途中该记录被其它操作（如重新提交确认）改走，
        // 或恢复时状态已变化。失败原因可在任务面板逐条查回。
        item.status = 'failed'
        item.message = `当前状态为「${current.status}」，仅「已确认」记录可撤回`
        appendEvent(job, 'item-failed', `ID ${item.id}：当前状态「${current.status}」，撤回未执行`)
      } else {
        const stamp = nowStamp()
        const updated: EntryRow = {
          ...current,
          status: target,
          pending: target !== lastStatus && target !== '已确认',
          abnormal,
          撤回批次: job.jobId,
          撤回时刻: stamp,
        }
        const next = [...rows]
        next[index] = updated
        // 一个分块内只做内存替换，分块结束统一落盘，避免逐条全量序列化。
        saveRows(moduleKey, next)
        item.status = 'succeeded'
        item.message = `已撤回（批次 ${job.jobId}）`
        item.withdrawnAt = stamp
        appendEvent(job, 'item-succeeded', `ID ${item.id} 已撤回`)
      }
    }

    chunkCount += 1
    if (chunkCount >= CHUNK_SIZE) {
      chunkCount = 0
      job.updatedAt = nowStamp()
      upsertJob(moduleKey, job)
      persist()
      flushBatchJobs()
      notifyChange(moduleKey)
      await yieldToBrowser()
      if (job.state !== 'running') return
    }
  }

  // 收尾：确保最后一个不足一个分块的部分也落盘。
  const failedCount = job.items.filter((item) => item.status === 'failed').length
  const succeededCount = job.items.filter((item) => item.status === 'succeeded').length
  job.state = failedCount > 0 ? 'failed' : 'completed'
  job.finishedAt = nowStamp()
  job.updatedAt = job.finishedAt
  appendEvent(
    job,
    job.state === 'completed' ? 'completed' : 'failed',
    job.state === 'completed'
      ? `批次完成，实际撤回 ${succeededCount} 条`
      : `批次结束：撤回 ${succeededCount} 条，失败 ${failedCount} 条`,
  )
  upsertJob(moduleKey, job)
  persist()
  flushBatchJobs()
  notifyChange(moduleKey)

  if (job.state === 'completed') {
    writeAuditEntry('批量撤回完成', `批次 ${job.jobId}：共撤回 ${succeededCount} 条`)
  } else {
    const detail = job.items
      .filter((item) => item.status === 'failed')
      .map((item) => `ID ${item.id}（${item.message}）`)
      .join('；')
    writeAuditEntry('批量撤回部分失败', `批次 ${job.jobId}：撤回 ${succeededCount} 条，失败 ${failedCount} 条。${detail}`)
  }
}

/**
 * 离开签名页 / 关闭标签页前把所有运行中的任务置为暂停并强制落盘，
 * 再打开时任务以 paused 状态呈现，可一键续办剩余记录。
 */
export function pauseAllRunningJobs(): void {
  for (const moduleKey of Object.keys(batchState)) {
    const job = activeJob(moduleKey)
    if (job && job.state === 'running') {
      job.state = 'paused'
      appendEvent(job, 'paused', '页面离开，任务自动暂停')
      upsertJob(moduleKey, job)
    }
  }
  flushBatchJobs()
  persist()
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', pauseAllRunningJobs)
}
