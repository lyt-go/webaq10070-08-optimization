<template>
  <section class="evidence-panel" data-testid="deploy-evidence-panel">
    <header class="evidence-head">
      <h3>部署核验入口 · 签名证据</h3>
      <p class="evidence-hint">
        按构建产物（签名对象）聚合。带撤回批次号的是原批已撤回的旧证据，不能作为核验依据；
        不带批次号、当前仍为「已确认」的是随后独立确认的新证据，按原资格呈现。
      </p>
    </header>

    <p v-if="!groups.length" class="batch-empty">暂无签名验证证据。</p>

    <article v-for="group in groups" :key="group.object" class="evidence-card" :data-eligible="group.eligible">
      <div class="evidence-card-head">
        <strong class="mono evidence-object">{{ group.object }}</strong>
        <span class="badge" :class="group.eligible ? 'badge-green' : 'badge-red'">
          {{ group.eligible ? '具备核验资格' : '无有效证据' }}
        </span>
        <span class="evidence-counts">
          有效确认 {{ group.activeCount }} 条 · 已撤回旧证据 {{ group.withdrawnCount }} 条
        </span>
      </div>
      <ul class="evidence-list">
        <li v-for="evidence in group.evidences" :key="evidence.id" class="evidence-item" :data-withdrawn="evidence.withdrawn">
          <span class="badge" :class="evidence.withdrawn ? 'badge-gray' : 'badge-blue'">
            {{ evidence.withdrawn ? '已撤回（原批旧证据）' : evidence.status }}
          </span>
          <span class="mono">SIGN 记录 #{{ evidence.id }}</span>
          <span>{{ evidence.algorithm }} / {{ evidence.result || '—' }}</span>
          <span v-if="evidence.withdrawn" class="evidence-batch mono">
            撤回批次 {{ evidence.batchId || '未登记批次' }} · {{ formatTime(evidence.withdrawnAt) }}
          </span>
          <span v-else class="evidence-new">独立确认的新证据 · 登记 {{ evidence.confirmedAt || '—' }}</span>
        </li>
      </ul>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { buildDeployEvidence, type DeployEvidenceGroup } from '@/domain/sign'
import type { EntryRow } from '@/data/types'

const props = defineProps<{ signRows: EntryRow[] }>()

const groups = computed<DeployEvidenceGroup[]>(() => buildDeployEvidence(props.signRows))

function formatTime(iso: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
</script>
