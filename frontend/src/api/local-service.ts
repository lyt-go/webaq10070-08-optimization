import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const isNegative = NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb))
  const stamp = new Date().toISOString()
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: isNegative,
    // 单条撤回同样留下撤回凭证，便于部署核验入口区分撤回旧证据与新确认证据。
    ...(isNegative ? { 撤回批次: `SINGLE-${stamp.slice(0, 10)}`, 撤回时刻: stamp } : {}),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}

// ===== JSON 导出与导入 =====
export function exportAllToJSON(): string {
  return JSON.stringify(allRows(), null, 2)
}
export function downloadAllJSON(): void {
  const content = exportAllToJSON()
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = 'build-trace-desk-export.json'
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url)
}
export type ImportResult = { ok: boolean; message: string; imported: number; skipped: number }
export function importFromJSON(jsonString: string, overwrite = false): ImportResult {
  let parsed: unknown
  try { parsed = JSON.parse(jsonString) } catch { return { ok: false, message: 'JSON 解析失败', imported: 0, skipped: 0 } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, message: '格式异常', imported: 0, skipped: 0 }
  const data = parsed as Record<string, unknown[]>; let imported = 0; let skipped = 0
  for (const [key, entries] of Object.entries(data)) {
    if (!MODULE_BY_KEY.has(key)) { skipped += (entries as unknown[]).length; continue }
    if (!Array.isArray(entries)) { skipped++; continue }
    const existing = overwrite ? [] : listRows(key); const valid: EntryRow[] = []
    for (const entry of entries) { if (entry && typeof entry === 'object' && 'id' in entry) { valid.push(entry as EntryRow); imported++ } else skipped++ }
    saveRows(key, overwrite ? valid : [...existing, ...valid])
  }
  return { ok: true, message: `导入成功${imported}条，跳过${skipped}条`, imported, skipped }
}
// ===== 批量操作 =====
export function batchConfirm(key: string): { processed: number; failed: number; errors: string[] } {
  const rows = listRows(key).filter(r => r.status === '待确认'); let p = 0, f = 0; const errors: string[] = []
  for (const row of rows) { const r = runAction(key, Number(row.id), '提交确认'); r.ok ? p++ : (f++, errors.push(`ID ${row.id}: ${r.message}`)) }
  return { processed: p, failed: f, errors }
}
export function batchRollback(key: string): { processed: number; failed: number; errors: string[] } {
  const rows = listRows(key).filter(r => r.status === '已确认'); let p = 0, f = 0; const errors: string[] = []
  for (const row of rows) { const r = runAction(key, Number(row.id), '撤回记录'); r.ok ? p++ : (f++, errors.push(`ID ${row.id}: ${r.message}`)) }
  return { processed: p, failed: f, errors }
}
export function cleanDrafts(key: string): { removed: number } {
  const r = listRows(key); saveRows(key, r.filter(row => row.status !== '草稿')); return { removed: r.filter(row => row.status === '草稿').length }
}
// ===== 跨模块综合报告 =====
export type CrossModuleReport = { moduleStats: { key: string; name: string; total: number; confirmed: number; pending: number; abnormal: number }[]; totalEntries: number; totalConfirmed: number; totalPending: number; totalAbnormal: number; overallHealth: string }
export function generateCrossModuleReport(): CrossModuleReport {
  const rows = allRows(); const ms: CrossModuleReport['moduleStats'] = []
  let te = 0, tc = 0, tp = 0, ta = 0
  for (const [, meta] of MODULE_BY_KEY) {
    const e = rows[meta.key] ?? []; const c = e.filter(r => r.status === '已确认').length
    te += e.length; tc += c; tp += e.filter(r => r.pending).length; ta += e.filter(r => r.abnormal).length
    ms.push({ key: meta.key, name: meta.name, total: e.length, confirmed: c, pending: e.filter(r => r.pending).length, abnormal: e.filter(r => r.abnormal).length })
  }
  const ar = te > 0 ? ta / te : 0; const cr = te > 0 ? tc / te : 0
  let oh = '良好'; if (ar > 0.2) oh = '严重异常'; else if (ar > 0.1 || cr < 0.5) oh = '需关注'; else if (cr < 0.8) oh = '一般'
  return { moduleStats: ms, totalEntries: te, totalConfirmed: tc, totalPending: tp, totalAbnormal: ta, overallHealth: oh }
}
// ===== 跨模块安全关联操作 =====
export function confirmDepAndCheckVuln(depId: number): ActionResult {
  const r = runAction('dep', depId, '确认清单'); if (!r.ok) return r
  const depRows = listRows('dep'); const d = depRows.find(dr => Number(dr.id) === depId)
  if (!d) return { ok: true, message: '依赖清单已确认' }
  const pkg = String(d['包名'] ?? ''); const vulnRows = listRows('vuln')
  const related = vulnRows.filter(v => String(v['受影响包'] ?? '') === pkg && v.status !== '已撤回')
  return { ok: true, message: `依赖清单已确认，发现${related.length}条关联漏洞记录` }
}
