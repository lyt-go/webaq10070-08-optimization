/**
 * 批量撤回的集成验证（node 环境，用 mock 的 window/localStorage 驱动真实模块）。
 * 由 tests/run-tests.mjs 用 esbuild 打包后执行。
 *
 * 模块在 mock 安装之后再动态导入，以触发真实的 window 事件监听注册
 * （local-store / batch-store 的 storage 监听、batch-rollback 的 pagehide 监听）。
 */
import type { EntryRow } from '@/data/types'

type Listener = (type: string, fn: (event?: unknown) => void) => void

type TestGlobals = {
  window: { localStorage: Storage; addEventListener: Listener }
  localStorage: Storage
  __ENTRY_WRITES__: { count: number }
}

type Modules = {
  batchRollback: typeof import('@/api/batch-rollback')
  batchStore: typeof import('@/data/batch-store')
  store: typeof import('@/data/local-store')
  sign: typeof import('@/domain/sign')
}

const ENTRIES_KEY = 'build-trace-desk:entries'
const BATCH_KEY = 'build-trace-desk:batch-jobs'

const listeners: { type: string; fn: (event?: unknown) => void }[] = []
let mod: Modules

function installMocks(): { storage: Map<string, string>; entryWrites: { count: number } } {
  const storage = new Map<string, string>()
  const entryWrites = { count: 0 }
  const localStorageMock: Storage = {
    get length() {
      return storage.size
    },
    clear: () => storage.clear(),
    getItem: (key: string) => storage.get(key) ?? null,
    key: (index: number) => [...storage.keys()][index] ?? null,
    removeItem: (key: string) => void storage.delete(key),
    setItem: (key: string, value: string) => {
      if (key === ENTRIES_KEY) entryWrites.count += 1
      storage.set(key, value)
    },
  }
  ;(globalThis as unknown as TestGlobals).localStorage = localStorageMock
  ;(globalThis as unknown as TestGlobals).window = {
    localStorage: localStorageMock,
    addEventListener: (type: string, fn: (event?: unknown) => void) => {
      listeners.push({ type, fn })
    },
  }
  ;(globalThis as unknown as TestGlobals).__ENTRY_WRITES__ = entryWrites
  return { storage, entryWrites }
}

function entryWriteCount(): number {
  return (globalThis as unknown as TestGlobals).__ENTRY_WRITES__.count
}

function dispatchWindowEvent(type: string, event?: unknown): void {
  for (const listener of listeners.filter((item) => item.type === type)) listener.fn(event)
}

// 每个场景换新 mock，并借真实的 storage 监听把内存缓存与任务快照清空，
// 达到与刷新页面相同的隔离效果。
function resetScenario(): void {
  installMocks()
  dispatchWindowEvent('storage', { key: ENTRIES_KEY, newValue: '{}' })
  dispatchWindowEvent('storage', { key: BATCH_KEY, newValue: '{}' })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitUntil(predicate: () => boolean, timeoutMs = 10000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时')
    await sleep(10)
  }
}

let passed = 0
function check(name: string, condition: boolean, detail = ''): void {
  if (!condition) throw new Error(`断言失败：${name}${detail ? ` — ${detail}` : ''}`)
  passed += 1
  console.log(`  ✓ ${name}`)
}

function seedConfirmed(count: number, extra: EntryRow[] = []): EntryRow[] {
  const rows: EntryRow[] = []
  for (let id = 1; id <= count; id += 1) {
    rows.push({
      id,
      status: '已确认',
      pending: false,
      abnormal: false,
      签名对象: `/dist/js/bundle.${id}.js`,
      签名算法: 'ECDSA-P256',
      验证结果: '通过',
      稿件标识: `SIGN-${String(id).padStart(4, '0')}`,
      经手编辑: '测试员',
      登记日期: '2025-12-10',
      备注: '',
    })
  }
  mod.store.saveRows('sign', [...rows, ...extra])
  mod.store.persist()
  return mod.store.listRows('sign')
}

function newVerification(id: number, object: string): EntryRow {
  return {
    id,
    status: '已确认',
    pending: false,
    abnormal: false,
    签名对象: object,
    签名算法: 'RSA-SHA256',
    验证结果: '通过',
    稿件标识: `SIGN-N${id}`,
    经手编辑: '另一窗口',
    登记日期: '2025-12-11',
    备注: '批次进行期间独立确认的新验证',
  }
}

async function scenarioA_FullBatchScopeFreezeAndCoalescing(): Promise<void> {
  console.log('场景 A：300 条全量撤回、受理范围冻结、合并落盘、实时进度')
  resetScenario()
  seedConfirmed(300, [
    {
      id: 500,
      status: '待确认',
      pending: true,
      abnormal: false,
      签名对象: '/dist/js/pending.js',
      签名算法: 'GPG',
      验证结果: '警告',
      稿件标识: 'SIGN-0500',
      经手编辑: '测试员',
      登记日期: '2025-12-10',
      备注: '',
    },
  ])

  let notifications = 0
  mod.store.subscribe(() => {
    notifications += 1
  })

  const ids = Array.from({ length: 300 }, (_, index) => index + 1)
  const start = mod.batchRollback.startBatchRollback('sign', ids)
  check('发起成功', start.ok, start.message)
  const jobId = mod.batchStore.listJobs('sign')[0].jobId

  // 批次进行中，另一窗口确认了一条新验证（同产物路径，模拟独立新证据）。
  mod.store.saveRows('sign', [...mod.store.listRows('sign'), newVerification(9001, '/dist/js/bundle.1.js')])

  // 采样进度：必须能观察到中间态，而不是 0 直接跳到 300。
  const samples = new Set<number>()
  const sampler = setInterval(() => {
    const progress = mod.batchRollback.getBatchProgress('sign', jobId)
    if (progress) samples.add(progress.succeeded)
  }, 5)
  await waitUntil(() => mod.batchStore.getJob('sign', jobId)?.state === 'completed')
  clearInterval(sampler)

  const finalRows = mod.store.listRows('sign')
  const withdrawn = finalRows.filter((row) => row.status === '已撤回')
  check('300 条全部撤回', withdrawn.length === 300, `实际 ${withdrawn.length}`)
  check(
    '每条都带撤回批次号与撤回时刻',
    withdrawn.every((row) => row['撤回批次'] === jobId && typeof row['撤回时刻'] === 'string' && String(row['撤回时刻']).length > 10),
  )
  const fresh = finalRows.find((row) => Number(row.id) === 9001)
  check('受理范围冻结：后来的新验证未被卷入撤回', !!fresh && fresh.status === '已确认' && !fresh['撤回批次'])
  const pending = finalRows.find((row) => Number(row.id) === 500)
  check('范围外的待确认记录保持原状', !!pending && pending.status === '待确认')
  check('观测到中间进度（非一步到位）', samples.size >= 3, `采样到 ${samples.size} 个不同进度值`)
  check('处理期间发出了变更通知', notifications >= 1)
  check(
    '落盘次数远少于逐条写入（合并写入生效）',
    entryWriteCount() <= 25,
    `实际 entries 写入 ${entryWriteCount()} 次`,
  )
  const audit = mod.store.listRows('audit')
  check(
    '撤回完成结果写入审计日志，可从应用查回',
    audit.some((row) => String(row['备注'] ?? '').includes(jobId) && String(row['操作名称']) === '批量撤回完成'),
  )
  check('任务快照保留，结果可查', mod.batchStore.listJobs('sign').some((job) => job.jobId === jobId && job.state === 'completed'))
}

async function scenarioB_PauseAndResume(): Promise<void> {
  console.log('场景 B：撤回途中暂停再恢复，只续办未实际撤回的记录')
  resetScenario()
  seedConfirmed(60)
  const ids = Array.from({ length: 60 }, (_, index) => index + 1)
  const start = mod.batchRollback.startBatchRollback('sign', ids)
  check('发起成功', start.ok, start.message)
  const jobId = mod.batchStore.listJobs('sign')[0].jobId

  mod.batchRollback.pauseBatchRollback('sign', jobId)
  const pausedJob = mod.batchStore.getJob('sign', jobId)!
  check('暂停状态已持久化', pausedJob.state === 'paused')
  const succeededAtPause = pausedJob.items.filter((item) => item.status === 'succeeded').length
  check('暂停时已有部分撤回', succeededAtPause >= 1 && succeededAtPause < 60, `暂停时成功 ${succeededAtPause} 条`)
  const diskRows = JSON.parse((globalThis as unknown as TestGlobals).localStorage.getItem(ENTRIES_KEY)!)
  const diskWithdrawn = diskRows.sign.filter((row: EntryRow) => row.status === '已撤回').length
  check('暂停即落盘：已撤回记录已在磁盘上', diskWithdrawn === succeededAtPause, `磁盘 ${diskWithdrawn} / 内存 ${succeededAtPause}`)

  const resume = mod.batchRollback.resumeBatchRollback('sign', jobId)
  check('恢复被接受', resume.ok, resume.message)
  await waitUntil(() => mod.batchStore.getJob('sign', jobId)?.state === 'completed')

  const job = mod.batchStore.getJob('sign', jobId)!
  check('恢复后全部完成', job.items.every((item) => item.status === 'succeeded'))
  const succeededIds = job.items.filter((item) => item.status === 'succeeded').map((item) => item.id)
  check('每条记录只处理一次（无重复撤回）', new Set(succeededIds).size === 60)
  check('事件日志记录了暂停与恢复', job.events.some((e) => e.kind === 'paused') && job.events.some((e) => e.kind === 'resumed'))
}

async function scenarioC_PartialFailureAndNewEvidence(): Promise<void> {
  console.log('场景 C：部分失败、复办后续办，且新验证始终保持核验资格')
  resetScenario()
  seedConfirmed(40)
  const ids = Array.from({ length: 40 }, (_, index) => index + 1)
  const start = mod.batchRollback.startBatchRollback('sign', ids)
  check('发起成功', start.ok, start.message)
  const jobId = mod.batchStore.listJobs('sign')[0].jobId
  mod.batchRollback.pauseBatchRollback('sign', jobId)

  // 撤回途中：3 条尚未撤回的记录被其它操作改成待确认；同产物出现一条独立新验证。
  const job = mod.batchStore.getJob('sign', jobId)!
  const pendingIds = job.items.filter((item) => item.status === 'pending').slice(0, 3).map((item) => item.id)
  check('暂停后仍有待办可制造失败', pendingIds.length === 3)
  let rows = mod.store
    .listRows('sign')
    .map((row) => (pendingIds.includes(Number(row.id)) ? { ...row, status: '待确认', pending: true } : row))
  rows.push(newVerification(9002, '/dist/js/bundle.1.js'))
  mod.store.saveRows('sign', rows)
  mod.store.persist()

  mod.batchRollback.resumeBatchRollback('sign', jobId)
  await waitUntil(() => ['failed', 'completed'].includes(mod.batchStore.getJob('sign', jobId)?.state ?? ''))
  const failedJob = mod.batchStore.getJob('sign', jobId)!
  check('部分失败时任务状态为 failed', failedJob.state === 'failed')
  check('恰好 3 条失败且原因可查', failedJob.items.filter((i) => i.status === 'failed').length === 3)
  check(
    '失败原因写明当前状态不可撤回',
    failedJob.items.filter((i) => i.status === 'failed').every((i) => i.message.includes('待确认')),
  )
  const newRowAfterFail = mod.store.listRows('sign').find((row) => Number(row.id) === 9002)
  check('新验证未被失败批次波及', !!newRowAfterFail && newRowAfterFail.status === '已确认' && !newRowAfterFail['撤回批次'])

  // 审计日志可查回部分失败状态。
  const audit = mod.store.listRows('audit')
  check(
    '部分失败状态写入审计日志',
    audit.some((row) => String(row['操作名称']) === '批量撤回部分失败' && String(row['备注'] ?? '').includes(jobId)),
  )

  // 复办：3 条记录重新回到已确认后，再次恢复只续办这 3 条。
  const reconfirmed = mod.store
    .listRows('sign')
    .map((row) => (pendingIds.includes(Number(row.id)) ? { ...row, status: '已确认', pending: false } : row))
  mod.store.saveRows('sign', reconfirmed)
  mod.store.persist()
  mod.batchRollback.resumeBatchRollback('sign', jobId)
  await waitUntil(() => mod.batchStore.getJob('sign', jobId)?.state === 'completed')
  const finalJob = mod.batchStore.getJob('sign', jobId)!
  check('复办续办后整批完成', finalJob.items.every((item) => item.status === 'succeeded'))
  const finalRows = mod.store.listRows('sign')
  check('原 40 条全部已撤回', finalRows.filter((row) => ids.includes(Number(row.id))).every((row) => row.status === '已撤回'))
  const newRowFinal = finalRows.find((row) => Number(row.id) === 9002)
  check('新验证自始至终保持已确认资格', !!newRowFinal && newRowFinal.status === '已确认')

  // 部署核验入口：同产物下撤回旧证据与独立新证据可区分。
  const groups = mod.sign.buildDeployEvidence(finalRows)
  const group = groups.find((item) => item.object === '/dist/js/bundle.1.js')
  check('证据分组存在', !!group)
  check('旧证据计为已撤回', group!.withdrawnCount >= 1)
  check('新证据计为有效确认', group!.activeCount === 1)
  check('存在新证据即具备核验资格', group!.eligible === true)
  const oldEvidence = group!.evidences.find((item) => item.withdrawn)
  check('撤回旧证据带批次号', !!oldEvidence && oldEvidence.batchId === jobId)
  const newEvidence = group!.evidences.find((item) => !item.withdrawn)
  check('新证据不带批次号', !!newEvidence && newEvidence.batchId === '')
  check(
    'evidenceFromBatch 能区分两条证据',
    mod.sign.evidenceFromBatch(finalRows.find((r) => Number(r.id) === 1)!, jobId) &&
      !mod.sign.evidenceFromBatch(newRowFinal!, jobId),
  )
}

async function scenarioD_PagehideAndReopen(): Promise<void> {
  console.log('场景 D：页面离开触发自动暂停，重开后可继续直至完成')
  resetScenario()
  seedConfirmed(80)
  const ids = Array.from({ length: 80 }, (_, index) => index + 1)
  mod.batchRollback.startBatchRollback('sign', ids)
  const jobId = mod.batchStore.listJobs('sign')[0].jobId
  await sleep(20)
  // 触发真实注册的 pagehide 监听（batch-rollback 模块在导入时登记）。
  dispatchWindowEvent('pagehide')

  const storedJobs = JSON.parse((globalThis as unknown as TestGlobals).localStorage.getItem(BATCH_KEY)!)
  const stored = storedJobs.sign.find((job: { jobId: string }) => job.jobId === jobId)
  check('pagehide 后任务以暂停态持久化', stored.state === 'paused')
  const storedRows = JSON.parse((globalThis as unknown as TestGlobals).localStorage.getItem(ENTRIES_KEY)!)
  const done = stored.items.filter((item: { status: string }) => item.status === 'succeeded').length
  check(
    '磁盘撤回数与任务快照一致',
    storedRows.sign.filter((row: EntryRow) => row.status === '已撤回').length === done,
  )

  // 模拟重新打开应用：直接基于持久化快照恢复。
  mod.batchRollback.resumeBatchRollback('sign', jobId)
  await waitUntil(() => mod.batchStore.getJob('sign', jobId)?.state === 'completed')
  check(
    '重开续办后 80 条全部撤回',
    mod.store.listRows('sign').filter((row) => ids.includes(Number(row.id))).every((row) => row.status === '已撤回'),
  )
}

async function scenarioE_ValidationAndGuards(): Promise<void> {
  console.log('场景 E：发起校验、并发守卫与证据资格边界')
  resetScenario()
  seedConfirmed(30)

  const empty = mod.batchRollback.startBatchRollback('sign', [])
  check('空受理范围被拒绝', !empty.ok && empty.message.includes('为空'))

  // 含一个不存在的 id：任务照常发起，该条标记失败，受理范围不被偷偷改写。
  const bad = mod.batchRollback.startBatchRollback('sign', [999, ...Array.from({ length: 30 }, (_, i) => i + 1)])
  check('含无效 id 的批次仍被接受', bad.ok)
  const jobId = mod.batchStore.listJobs('sign')[0].jobId

  // 首批次仍在运行时发起第二批次必须被拒绝。
  const conflict = mod.batchRollback.startBatchRollback('sign', [1])
  check('已有进行中任务时拒绝新批次', !conflict.ok && conflict.message.includes('进行中'))

  await waitUntil(() => ['failed', 'completed'].includes(mod.batchStore.getJob('sign', jobId)?.state ?? ''))
  const job = mod.batchStore.getJob('sign', jobId)!
  check('无效 id 留在快照内并写明原因', job.items.some((item) => item.id === 999 && item.status === 'failed' && item.message.includes('不存在')))
  check('其余 30 条正常撤回', job.items.filter((item) => item.id !== 999).every((item) => item.status === 'succeeded'))
  mod.batchStore.removeJob('sign', jobId)

  // 仅含撤回证据的产物不具备核验资格。
  const onlyWithdrawn: EntryRow[] = [
    {
      id: 1,
      status: '已撤回',
      pending: false,
      abnormal: true,
      签名对象: '/dist/js/only-old.js',
      签名算法: 'Ed25519',
      验证结果: '通过',
      稿件标识: 'SIGN-0001',
      经手编辑: '测试员',
      登记日期: '2025-12-10',
      备注: '',
      撤回批次: 'RB-TEST',
      撤回时刻: '2025-12-10T08:00:00.000Z',
    },
  ]
  const groups = mod.sign.buildDeployEvidence(onlyWithdrawn)
  check('只有撤回旧证据时无核验资格', groups[0].eligible === false && groups[0].activeCount === 0 && groups[0].withdrawnCount === 1)
}

async function scenarioF_MidChunkCrashIdempotency(): Promise<void> {
  console.log('场景 F：分块落盘前崩溃（记录已撤回但任务项仍 pending），恢复不重复撤回')
  resetScenario()
  seedConfirmed(30)
  const ids = Array.from({ length: 30 }, (_, index) => index + 1)
  const start = mod.batchRollback.startBatchRollback('sign', ids)
  check('发起成功', start.ok, start.message)
  const jobId = mod.batchStore.listJobs('sign')[0].jobId
  mod.batchRollback.pauseBatchRollback('sign', jobId)

  // 模拟崩溃不一致：磁盘上 ID 1 已带批次撤回，但任务快照里它仍是 pending。
  const job = mod.batchStore.getJob('sign', jobId)!
  const targetItem = job.items.find((item) => item.id === 1)!
  targetItem.status = 'pending'
  targetItem.message = ''
  targetItem.withdrawnAt = null
  check('前置条件：ID 1 在任务里仍待办', targetItem.status === 'pending')
  const crashedRows = mod.store.listRows('sign').map((row) =>
    Number(row.id) === 1
      ? {
          ...row,
          status: '已撤回',
          pending: false,
          abnormal: true,
          撤回批次: jobId,
          撤回时刻: '2025-12-10T00:00:00.000Z',
        }
      : row,
  )
  mod.store.saveRows('sign', crashedRows)
  mod.store.persist()
  // 强制把任务快照也写回磁盘，与「关闭重开」一致。
  mod.batchStore.flushBatchJobs()

  mod.batchRollback.resumeBatchRollback('sign', jobId)
  await waitUntil(() => mod.batchStore.getJob('sign', jobId)?.state === 'completed')
  const recovered = mod.store.listRows('sign').find((row) => Number(row.id) === 1)!
  check('已撤回记录未被重复处理（撤回时刻保持原值）', recovered['撤回时刻'] === '2025-12-10T00:00:00.000Z')
  check('任务项被纠正为 succeeded', mod.batchStore.getJob('sign', jobId)!.items.find((item) => item.id === 1)!.status === 'succeeded')
  check('整批最终完成', mod.batchStore.getJob('sign', jobId)!.items.every((item) => item.status === 'succeeded'))
}

async function main(): Promise<void> {
  installMocks()
  mod = {
    batchRollback: await import('@/api/batch-rollback'),
    batchStore: await import('@/data/batch-store'),
    store: await import('@/data/local-store'),
    sign: await import('@/domain/sign'),
  }
  await scenarioA_FullBatchScopeFreezeAndCoalescing()
  await scenarioB_PauseAndResume()
  await scenarioC_PartialFailureAndNewEvidence()
  await scenarioD_PagehideAndReopen()
  await scenarioE_ValidationAndGuards()
  await scenarioF_MidChunkCrashIdempotency()
  console.log(`\n全部通过：${passed} 条断言`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
