<template>
  <section class="batch-panel" data-testid="batch-job-panel">
    <header class="batch-panel-head">
      <h3>批次撤回任务</h3>
      <span class="batch-panel-hint">受理范围在发起时冻结，离开页面后可随时回来续办</span>
    </header>

    <p v-if="!jobs.length" class="batch-empty">暂无撤回批次。勾选下方「已确认」记录后发起批量撤回。</p>

    <article v-for="job in jobs" :key="job.jobId" class="job-card" :data-testid="`job-card-${job.jobId}`" :data-state="job.state">
      <div class="job-card-head">
        <div>
          <strong class="mono">{{ job.jobId }}</strong>
          <span class="badge" :class="stateBadge(job.state)">{{ stateLabel(job.state) }}</span>
        </div>
        <span class="job-time">发起 {{ formatTime(job.createdAt) }}</span>
      </div>

      <div class="job-progress" :data-testid="`job-progress-${job.jobId}`">
        <div class="progress-wrap">
          <div
            class="progress-bar"
            :class="job.state === 'failed' ? 'bar-yellow' : 'bar-green'"
            :style="{ width: progressPercent(job) + '%' }"
          ></div>
        </div>
        <p class="job-counts">
          共 {{ job.items.length }} 条 · 已撤回
          <strong>{{ countBy(job, 'succeeded') }}</strong>
          · 待办 <strong>{{ countBy(job, 'pending') }}</strong>
          · 失败 <strong class="error-text">{{ countBy(job, 'failed') }}</strong>
        </p>
      </div>

      <div class="job-actions">
        <button
          v-if="job.state === 'paused'"
          class="btn primary"
          type="button"
          :data-testid="`job-resume-${job.jobId}`"
          @click="$emit('resume', job.jobId)"
        >
          继续处理剩余 {{ countBy(job, 'pending') + countBy(job, 'failed') }} 条
        </button>
        <button
          v-if="job.state === 'running'"
          class="btn"
          type="button"
          :data-testid="`job-pause-${job.jobId}`"
          @click="$emit('pause', job.jobId)"
        >
          暂停
        </button>
        <button
          v-if="job.state === 'completed' || job.state === 'failed'"
          class="btn ghost"
          type="button"
          :data-testid="`job-dismiss-${job.jobId}`"
          @click="$emit('dismiss', job.jobId)"
        >
          清除记录
        </button>
      </div>

      <details v-if="failedItems(job).length" class="job-failures" :data-testid="`job-failures-${job.jobId}`">
        <summary>失败 / 未撤回记录（{{ failedItems(job).length }} 条）— 恢复时仅这些会被重新核对</summary>
        <ul class="failure-list">
          <li v-for="item in failedItems(job)" :key="item.id" class="failure-item">
            <span class="mono">ID {{ item.id }}</span>
            <span>{{ item.message }}</span>
          </li>
        </ul>
      </details>

      <details class="job-events">
        <summary>批次事件日志（{{ job.events.length }} 条）</summary>
        <ol class="event-list">
          <li v-for="(event, index) in [...job.events].reverse()" :key="index">
            <span class="mono event-time">{{ formatTime(event.at) }}</span>
            <span :class="`event-kind event-${event.kind}`">{{ eventKindLabel(event.kind) }}</span>
            <span>{{ event.message }}</span>
          </li>
        </ol>
      </details>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import type { BatchItem, BatchJob, BatchJobState } from '@/data/batch-store'

const props = defineProps<{ jobs: BatchJob[] }>()
defineEmits<{
  (event: 'resume', jobId: string): void
  (event: 'pause', jobId: string): void
  (event: 'dismiss', jobId: string): void
}>()

const jobs = computed(() => props.jobs)

function countBy(job: BatchJob, status: BatchItem['status']): number {
  return job.items.filter((item) => item.status === status).length
}

function failedItems(job: BatchJob): BatchItem[] {
  return job.items.filter((item) => item.status === 'failed')
}

function progressPercent(job: BatchJob): number {
  if (job.items.length === 0) return 0
  const done = countBy(job, 'succeeded') + countBy(job, 'failed') + countBy(job, 'skipped')
  return Math.round((done / job.items.length) * 100)
}

function stateLabel(state: BatchJobState): string {
  return { running: '处理中', paused: '已暂停', completed: '已完成', failed: '部分失败' }[state]
}

function stateBadge(state: BatchJobState): string {
  return {
    running: 'badge-blue',
    paused: 'badge-yellow',
    completed: 'badge-green',
    failed: 'badge-red',
  }[state]
}

function eventKindLabel(kind: string): string {
  const map: Record<string, string> = {
    created: '发起',
    resumed: '恢复',
    paused: '暂停',
    'item-succeeded': '撤回',
    'item-failed': '失败',
    completed: '完成',
    failed: '部分失败',
  }
  return map[kind] ?? kind
}

function formatTime(iso: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
</script>
