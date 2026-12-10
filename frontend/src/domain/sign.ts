import type { EntryRow } from '@/data/types'

export const MODULE = 'sign'
export const ENTITY = '签名验证'
export const NAME = '签名验证'
export const OPERATION_TERM = "验证签名"
export const FIELDS = ["签名对象", "签名算法", "验证结果", "稿件标识", "经手编辑", "登记日期", "备注"]
export const REQUIRED_FIELDS = ["签名对象", "签名算法", "验证结果"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"验证签名": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

const VALID_ALGOS = ['RSA-SHA256', 'ECDSA-P256', 'Ed25519', 'HMAC-SHA256', 'GPG']
const VALID_RESULTS = ['通过', '未通过', '警告', '跳过']

export function validate(values: Record<string, string>): string[] {
  const errors: string[] = []
  for (const f of REQUIRED_FIELDS) { if (!values[f]?.trim()) errors.push(f) }
  if (values['签名算法']?.trim() && !VALID_ALGOS.includes(values['签名算法'].trim())) errors.push(`签名算法必须为：${VALID_ALGOS.join('、')}`)
  if (values['验证结果']?.trim() && !VALID_RESULTS.includes(values['验证结果'].trim())) errors.push(`验证结果必须为：${VALID_RESULTS.join('、')}`)
  if (values['签名对象']?.trim() && values['签名对象'].trim().length < 5) errors.push('签名对象路径长度不足')
  if (values['稿件标识']?.trim() && !/^SIGN-\d{4}$/.test(values['稿件标识'].trim())) errors.push('稿件标识格式需为 SIGN-XXXX')
  return errors
}

export function actionTarget(action: string): string | undefined { return ACTION_RULES[action] }

export function domainSnapshot(rows: EntryRow[]) {
  const b = Object.fromEntries(STATUS_ORDER.map(s => [s, rows.filter(r => r.status === s).length]))
  const rd: Record<string, number> = {}; for (const r of rows) { rd[String(r['验证结果'] ?? '')] = (rd[String(r['验证结果'] ?? '')] || 0) + 1 }
  const ad: Record<string, number> = {}; for (const r of rows) { ad[String(r['签名算法'] ?? '')] = (ad[String(r['签名算法'] ?? '')] || 0) + 1 }
  const passed = rows.filter(r => String(r['验证结果'] ?? '') === '通过').length
  return { module: MODULE, entity: ENTITY, artifact: `${ENTITY}状态记录`, count: rows.length, abnormal: rows.filter(r => r.abnormal).length, byStatus: b, resultDist: rd, algoDist: ad, passed, passRate: rows.length > 0 ? ((passed / rows.length) * 100).toFixed(1) + '%' : '0%' }
}

export function signsByAlgorithm(rows: EntryRow[]): Record<string, number> { const d: Record<string, number> = {}; for (const r of rows) { d[String(r['签名算法'] ?? '未知')] = (d[String(r['签名算法'] ?? '未知')] || 0) + 1 } return d }

export function signsByResult(rows: EntryRow[]): Record<string, number> {
  const d: Record<string, number> = {}
  for (const r of rows) { d[String(r['验证结果'] ?? '未知')] = (d[String(r['验证结果'] ?? '未知')] || 0) + 1 }
  return d
}

export function failedSigns(rows: EntryRow[]): EntryRow[] { return rows.filter(r => String(r['验证结果'] ?? '') === '未通过') }

export function warningSigns(rows: EntryRow[]): EntryRow[] { return rows.filter(r => String(r['验证结果'] ?? '') === '警告') }

export function signsByEditor(rows: EntryRow[]): Record<string, number> {
  const d: Record<string, number> = {}; for (const r of rows) { d[String(r['经手编辑'] ?? '未知')] = (d[String(r['经手编辑'] ?? '未知')] || 0) + 1 }
  return d
}

// 跨模块：检查签名对象是否与构建产物路径匹配
export function checkSignAgainstArtifact(signObject: string, artifactRows: EntryRow[]): boolean {
  return artifactRows.some(r => String(r['产物路径'] ?? '').includes(signObject) || signObject.includes(String(r['产物路径'] ?? '')))
}

// 按算法和结果交叉分析
export function signCrossAnalysis(rows: EntryRow[]): { algorithm: string; passed: number; failed: number; warned: number }[] {
  const map = new Map<string, { passed: number; failed: number; warned: number }>()
  for (const r of rows) {
    const algo = String(r['签名算法'] ?? '未知')
    const result = String(r['验证结果'] ?? '')
    const m = map.get(algo) || { passed: 0, failed: 0, warned: 0 }
    if (result === '通过') m.passed++
    else if (result === '未通过') m.failed++
    else if (result === '警告') m.warned++
    map.set(algo, m)
  }
  return [...map.entries()].map(([algorithm, v]) => ({ algorithm, ...v }))
}

// 按签名对象分组统计
export function signsByObject(rows: EntryRow[]): Record<string, number> {
  const d: Record<string, number> = {}; for (const r of rows) { d[String(r['签名对象'] ?? '未知')] = (d[String(r['签名对象'] ?? '未知')] || 0) + 1 }
  return d
}

// ===== 部署核验入口的签名证据区分 =====
// 一批撤回进行期间，同一产物可能随后又产生一条独立确认的新验证。
// 核验入口必须分清：带「撤回批次」的是原批已撤回的旧证据（不可作为核验依据），
// 不带批次号且当前仍为「已确认」的是随后独立确认的新证据（继续按原资格呈现）。
export type SignEvidence = {
  id: number
  object: string
  algorithm: string
  result: string
  status: string
  withdrawn: boolean
  batchId: string
  withdrawnAt: string
  confirmedAt: string
}

export type DeployEvidenceGroup = {
  object: string
  evidences: SignEvidence[]
  /** 当前仍有效的确认证据数（撤回的旧证据不计入） */
  activeCount: number
  /** 已撤回的旧证据数 */
  withdrawnCount: number
  /** 是否具备部署核验资格：存在至少一条当前有效的已确认证据 */
  eligible: boolean
}

export function toSignEvidence(row: EntryRow): SignEvidence {
  const withdrawn = String(row.status) === '已撤回'
  return {
    id: Number(row.id),
    object: String(row['签名对象'] ?? '未知'),
    algorithm: String(row['签名算法'] ?? '未知'),
    result: String(row['验证结果'] ?? ''),
    status: String(row.status ?? ''),
    withdrawn,
    batchId: withdrawn ? String(row['撤回批次'] ?? '') : '',
    withdrawnAt: withdrawn ? String(row['撤回时刻'] ?? '') : '',
    confirmedAt: withdrawn ? '' : String(row['登记日期'] ?? ''),
  }
}

/**
 * 按签名对象（即构建产物路径）聚合证据。
 * 撤回的旧证据与后来独立确认的新证据在同一组里分别列示，
 * 资格只看当前仍有效的确认证据，撤回不会把同产物的新证据一并否决。
 */
export function buildDeployEvidence(rows: EntryRow[]): DeployEvidenceGroup[] {
  const groups = new Map<string, DeployEvidenceGroup>()
  for (const row of rows) {
    const evidence = toSignEvidence(row)
    let group = groups.get(evidence.object)
    if (!group) {
      group = { object: evidence.object, evidences: [], activeCount: 0, withdrawnCount: 0, eligible: false }
      groups.set(evidence.object, group)
    }
    group.evidences.push(evidence)
    if (evidence.withdrawn) {
      group.withdrawnCount += 1
    } else if (evidence.status === '已确认') {
      group.activeCount += 1
    }
  }
  for (const group of groups.values()) {
    group.eligible = group.activeCount > 0
    // 已撤回的旧证据排在后面，新确认的证据排在前面，审查时一眼能分清。
    group.evidences.sort((a, b) => Number(a.withdrawn) - Number(b.withdrawn) || a.id - b.id)
  }
  return [...groups.values()].sort((a, b) => a.object.localeCompare(b.object))
}

/**
 * 某条撤回记录是否属于指定批次：用于核验入口把原批撤回证据与
 * 随后独立确认的新证据明确区分开。
 */
export function evidenceFromBatch(row: EntryRow, batchId: string): boolean {
  return String(row.status) === '已撤回' && String(row['撤回批次'] ?? '') === batchId
}