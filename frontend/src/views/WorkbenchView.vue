<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export-csv" type="button" @click="exportRows">
          导出CSV清单
        </button>
        <button class="btn" data-testid="export-json" type="button" @click="exportJSON">
          导出JSON
        </button>
        <button class="btn" data-testid="batch-confirm" type="button" @click="batchConfirmAll" :disabled="batchPending === 0">
          批量确认({{ batchPending }})
        </button>
        <button
          v-if="!isSign"
          class="btn ghost"
          data-testid="batch-rollback"
          type="button"
          @click="batchRollbackAll"
          :disabled="confirmedCount === 0"
        >
          批量撤回({{ confirmedCount }})
        </button>
        <button
          v-else
          class="btn ghost"
          data-testid="batch-rollback"
          type="button"
          @click="startSelectedRollback"
          :disabled="selectedIds.size === 0 || hasActiveRollback"
        >
          批量撤回所选({{ selectedIds.size }})
        </button>
      </div>
    </header>

    <!-- 撤回任务实时进度条：批次在后台分块推进时也能看到办理进度 -->
    <div v-if="activeProgress" class="batch-live" data-testid="batch-live-progress">
      <div class="batch-live-head">
        <strong class="mono">{{ activeProgress.jobId }}</strong>
        <span class="badge" :class="activeProgress.state === 'running' ? 'badge-blue' : 'badge-yellow'">
          {{ activeProgress.state === 'running' ? '处理中' : '已暂停' }}
        </span>
        <span>
          已撤回 {{ activeProgress.succeeded }} / {{ activeProgress.total }}
          <template v-if="activeProgress.failed"> · 失败 {{ activeProgress.failed }}</template>
        </span>
      </div>
      <div class="progress-wrap">
        <div
          class="progress-bar bar-green"
          :style="{ width: livePercent + '%' }"
          role="progressbar"
          :aria-valuenow="livePercent"
          aria-valuemin="0"
          aria-valuemax="100"
        ></div>
      </div>
    </div>

    <BatchJobPanel
      v-if="isSign && batchJobs.length"
      :jobs="batchJobs"
      @resume="resumeRollback"
      @pause="pauseRollback"
      @dismiss="dismissRollback"
    />

    <DeployEvidencePanel v-if="isDeploy" :sign-rows="signRowsForDeploy" />

    <details class="cross-module-panel" v-if="crossModuleData.length">
      <summary>跨模块关联数据</summary>
      <ul class="cross-list">
        <li v-for="item in crossModuleData" :key="item.label">
          <strong>{{ item.label }}</strong>：{{ item.value }}
        </li>
      </ul>
    </details>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <!-- 选择提示：勾选范围只来自当前查询结果，发起后即冻结，后续筛选不影响受理范围 -->
    <p v-if="isSign" class="selection-hint" data-testid="selection-hint">
      已勾选 <strong>{{ selectedIds.size }}</strong> 条「已确认」记录；受理范围在发起撤回时冻结，
      切换筛选或翻到其它模块核对产物都不会改变它。
    </p>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-if="isSign" class="select-cell">
            <input
              type="checkbox"
              data-testid="select-all"
              :checked="allVisibleSelected"
              :indeterminate.prop="someVisibleSelected && !allVisibleSelected"
              @change="toggleSelectAll"
              aria-label="全选当前可见的已确认记录"
            />
          </th>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in rows"
          :key="String(row.id)"
          :data-testid="`row-${row.id}`"
          :data-status="String(row.status)"
          :data-selected="isSign && selectedIds.has(Number(row.id))"
        >
          <td v-if="isSign" class="select-cell">
            <input
              v-if="String(row.status) === '已确认'"
              type="checkbox"
              :data-testid="`select-row-${row.id}`"
              :value="Number(row.id)"
              v-model="selectedChecks"
            />
            <span v-else class="select-disabled" title="仅已确认记录可纳入撤回批次">—</span>
          </td>
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>
            {{ row.status }}
            <span v-if="isSign && row['撤回批次']" class="badge badge-gray withdraw-batch" :data-testid="`batch-tag-${row.id}`">
              撤回批次 {{ row['撤回批次'] }}
            </span>
          </td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2 + (isSign ? 1 : 0)" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  downloadAllJSON,
  listEntries,
  moduleMeta,
  runAction as applyAction,
  batchConfirm,
  batchRollback,
} from '@/api/local-service'
import {
  listJobs,
  removeJob,
  type BatchJob,
} from '@/data/batch-store'
import {
  getBatchProgress,
  pauseBatchRollback,
  resumeBatchRollback,
  startBatchRollback,
  type BatchRollbackProgress,
} from '@/api/batch-rollback'
import { listRows, subscribe } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import BatchJobPanel from '@/components/BatchJobPanel.vue'
import DeployEvidencePanel from '@/components/DeployEvidencePanel.vue'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const isSign = props.moduleKey === 'sign'
const isDeploy = props.moduleKey === 'deploy'

const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

// ===== 撤回批次勾选（仅签名验证模块） =====
// selectedChecks 绑定复选框，selectedIds 派生为冻结前的受理范围；
// 发起任务后这批 id 由任务快照持有，与当前可见行彻底解耦。
const selectedChecks = ref<number[]>([])
const selectedIds = computed(() => new Set(selectedChecks.value.map((id) => Number(id))))
const selectableVisible = computed(() => rows.value.filter((row) => String(row.status) === '已确认'))
const allVisibleSelected = computed(
  () => selectableVisible.value.length > 0 && selectableVisible.value.every((row) => selectedIds.value.has(Number(row.id))),
)
const someVisibleSelected = computed(() => selectableVisible.value.some((row) => selectedIds.value.has(Number(row.id))))

const batchJobs = ref<BatchJob[]>([])
const activeProgress = ref<BatchRollbackProgress | null>(null)
const hasActiveRollback = computed(() => activeProgress.value !== null)
const livePercent = computed(() => {
  const progress = activeProgress.value
  if (!progress || progress.total === 0) return 0
  return Math.round(((progress.succeeded + progress.failed) / progress.total) * 100)
})

function refreshBatchState() {
  if (!isSign) return
  batchJobs.value = listJobs(props.moduleKey)
  activeProgress.value = getBatchProgress(props.moduleKey)
}

function toggleSelectAll() {
  const visibleIds = selectableVisible.value.map((row) => Number(row.id))
  if (allVisibleSelected.value) {
    const visibleSet = new Set(visibleIds)
    selectedChecks.value = selectedChecks.value.filter((id) => !visibleSet.has(Number(id)))
  } else {
    const merged = new Set([...selectedChecks.value, ...visibleIds])
    selectedChecks.value = [...merged]
  }
}

function startSelectedRollback() {
  errorMessage.value = ''
  const ids = [...selectedIds.value]
  const result = startBatchRollback(props.moduleKey, ids)
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  // 受理范围已交给任务快照冻结，清空勾选以便审查员继续核对列表。
  selectedChecks.value = []
  refreshBatchState()
}

function pauseRollback(jobId: string) {
  const result = pauseBatchRollback(props.moduleKey, jobId)
  if (!result.ok) errorMessage.value = result.message
  refreshBatchState()
}

function resumeRollback(jobId: string) {
  errorMessage.value = ''
  const result = resumeBatchRollback(props.moduleKey, jobId)
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  refreshBatchState()
}

function dismissRollback(jobId: string) {
  removeJob(props.moduleKey, jobId)
  refreshBatchState()
}

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)
const confirmedCount = computed(() => rows.value.filter(r => r.status === '已确认').length)
const batchPending = computed(() => rows.value.filter(r => r.status === '待确认').length)

// 部署核验入口直接读取签名验证记录，撤回旧证据与新确认证据由证据面板区分。
const signRowsForDeploy = computed(() => listRows('sign'))

// 跨模块关联数据展示
const crossModuleData = computed(() => {
  const items: { label: string; value: string }[] = []
  try {
    if (meta.key === 'dep') {
      const vulnRows = listRows('vuln')
      const relatedCount = rows.value.filter(r => vulnRows.some(v => String(v['受影响包'] ?? '') === String(r['包名'] ?? ''))).length
      items.push({ label: '关联漏洞包数', value: String(relatedCount) })
      items.push({ label: '漏洞记录总数', value: String(vulnRows.length) })
    }
    if (meta.key === 'vuln') {
      const depRows = listRows('dep')
      items.push({ label: '依赖清单数', value: String(depRows.length) })
    }
    if (meta.key === 'artifact') {
      const signRows = listRows('sign')
      const relatedSigns = rows.value.filter(r => signRows.some(s => String(s['签名对象'] ?? '') === String(r['产物路径'] ?? ''))).length
      items.push({ label: '关联签名验证数', value: String(relatedSigns) })
    }
    if (meta.key === 'sign') {
      const artifactRows = listRows('artifact')
      items.push({ label: '构建产物数', value: String(artifactRows.length) })
    }
    if (meta.key === 'config') {
      const envRows = listRows('env_var')
      items.push({ label: '环境变量数', value: String(envRows.length) })
    }
    if (meta.key === 'license') {
      const depRows = listRows('dep')
      items.push({ label: '依赖清单数', value: String(depRows.length) })
    }
    if (meta.key === 'monitor') {
      const alertCount = rows.value.filter(r => (Number(r['当前值']) || 0) > (Number(r['阈值']) || Infinity)).length
      items.push({ label: '告警项数', value: String(alertCount) })
    }
  } catch { /* ignore */ }
  return items
})

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function exportJSON() {
  errorMessage.value = ''
  try { downloadAllJSON() } catch (error) { errorMessage.value = error instanceof Error ? error.message : 'JSON导出失败' }
}

async function batchConfirmAll() {
  errorMessage.value = ''
  try {
    const result = batchConfirm(meta.key)
    errorMessage.value = result.errors.length ? `批量确认：成功${result.processed}条，失败${result.failed}条` : `批量确认完成：处理${result.processed}条`
    await reload()
  } catch (error) { errorMessage.value = error instanceof Error ? error.message : '批量确认失败' }
}

async function batchRollbackAll() {
  errorMessage.value = ''
  try {
    const result = batchRollback(meta.key)
    errorMessage.value = result.errors.length ? `批量撤回：成功${result.processed}条，失败${result.failed}条` : `批量撤回完成：处理${result.processed}条`
    await reload()
  } catch (error) { errorMessage.value = error instanceof Error ? error.message : '批量撤回失败' }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    pruneSelection()
    if (isSign || isDeploy) refreshBatchState()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

// 记录状态变化（例如撤回成功、另一窗口确认了新验证）后，剔除已经不可选的勾选，
// 但绝不动任务快照里冻结的受理范围。
function pruneSelection() {
  if (!isSign) return
  const selectable = new Set(
    rows.value.filter((row) => String(row.status) === '已确认').map((row) => Number(row.id)),
  )
  const pruned = selectedChecks.value.filter((id) => selectable.has(Number(id)))
  if (pruned.length !== selectedChecks.value.length) {
    selectedChecks.value = pruned
  }
}

// 数据层与批次任务的订阅：任务分块推进或其它窗口写入时，列表自动刷新，
// 审查员回到签名页就能逐条辨别「已撤回 / 仍可复办」。
let unsubscribe: (() => void) | null = null
let progressTimer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  void reload()
  refreshBatchState()
  unsubscribe = subscribe((key) => {
    if (key === '*' || key === props.moduleKey || (isDeploy && key === 'sign') || key === 'audit') {
      void reload()
    }
    refreshBatchState()
  })
  // 任务状态（含进度）是响应式快照，定时同步兜底，保证暂停/恢复即时反映。
  progressTimer = setInterval(refreshBatchState, 300)
})

onUnmounted(() => {
  if (unsubscribe) unsubscribe()
  if (progressTimer) clearInterval(progressTimer)
})
</script>
