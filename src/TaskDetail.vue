<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import ScreeningResults from './ScreeningResults.vue'
import type { ScreeningAction, ScreeningContext, ScreeningResultPage, ScreeningView } from './screeningTypes'
import { historyTaskAssessment, historyTaskStatus, historyViewState, inputHistoryStatus,
  makeHistoryIntent, matchesHistoryIntent } from './screeningHistoryTypes'
import type { ScreeningHistoryIntent, ScreeningTaskDetail, ScreeningTaskDetailQuery } from './screeningHistoryTypes'

const props = defineProps<{ context: ScreeningContext; query: ScreeningTaskDetailQuery; view: ScreeningView<ScreeningTaskDetail> }>()
const emit = defineEmits<{ viewResult: [intent: ScreeningHistoryIntent] }>()
let alive = true
onBeforeUnmount(() => { alive = false })
const state = computed(() => {
  const status = historyViewState(props.context, props.view, props.query)
  if ((status === 'ready' || status === 'stale') && (props.view.state === 'ready' || props.view.state === 'stale')
    && (!props.query.taskId.trim() || props.view.value.task.id !== props.query.taskId)) return 'unknown'
  return status
})
const detail = computed(() => ['ready', 'stale'].includes(state.value)
  && (props.view.state === 'ready' || props.view.state === 'stale') ? props.view.value : null)
const messages = { not_submitted: '尚未读取任务详情', loading: '详情快照读取中', unknown: '任务或详情快照归属尚未确认',
  blocked: '详情能力尚未接入', unavailable: '详情服务暂不可用', forbidden: '当前账号无任务详情读取权限' }
const entries = computed(() => {
  const value = detail.value, view = props.view
  if (!value || (view.state !== 'ready' && view.state !== 'stale')) return []
  const intent = { ...makeHistoryIntent(view.scope, value.snapshot, 'view_result'), taskId: value.task.id, taskRevision: value.task.revision }
  const resultsView: ScreeningView<ScreeningResultPage> = {
    state: state.value === 'ready' ? 'ready' : 'stale', scope: { ...view.scope }, receivedAt: view.receivedAt,
    value: { task: value.task, results: value.results, total: value.resultsTotal, hasMore: value.resultsHaveMore },
  }
  return [{ key: JSON.stringify(intent), intent, resultsView }]
})
function viewResult(snapshotIntent: ScreeningHistoryIntent, resultIntent: ScreeningAction) {
  const value = detail.value
  if (!alive || state.value !== 'ready' || !value || !matchesHistoryIntent(props.context, value.snapshot, snapshotIntent)
    || value.task.id !== snapshotIntent.taskId || value.task.revision !== snapshotIntent.taskRevision
    || resultIntent.accountId !== snapshotIntent.accountId || resultIntent.authEpoch !== snapshotIntent.authEpoch
    || resultIntent.viewGeneration !== snapshotIntent.viewGeneration || resultIntent.taskId !== value.task.id
    || resultIntent.taskRevision !== value.task.revision || !value.results.some(result => result.taskId === value.task.id
      && result.id === resultIntent.resultId && result.revision === resultIntent.resultRevision)) return
  emit('viewResult', { ...snapshotIntent, resultId: resultIntent.resultId, resultRevision: resultIntent.resultRevision })
}
</script>

<template>
  <section class="card task-detail" aria-label="筛查任务详情" :data-detail-state="state">
    <h2>筛查任务详情</h2>
    <p class="muted">历史记录只读；当前模型或来源不可读时不重算旧任务，不加载原图或启动服务。</p>
    <p v-if="!detail" role="status">{{ messages[state as keyof typeof messages] || '详情状态未知' }}</p>
    <template v-else>
      <p v-if="state === 'stale'" role="status">上次成功详情已过期；以下仅为历史快照，不代表当前状态。</p>
      <h3>{{ detail.task.id }}</h3>
      <p role="status">{{ state === 'stale' ? '上次快照：' : '' }}{{ historyTaskStatus(detail.task) }}</p>
      <p>{{ historyTaskAssessment(detail.task) }}</p>
      <dl>
        <div><dt>任务修订 / 快照序列</dt><dd>{{ detail.task.revision }} / {{ detail.snapshot.sequence }}</dd></div>
        <div><dt>操作者显示快照</dt><dd>{{ detail.task.operator.displayName || '未知' }} / {{ detail.task.operator.id || '未知' }}</dd></div>
        <div><dt>来源显示快照</dt><dd>{{ detail.sourceDisplay || '未知' }}</dd></div>
        <div><dt>创建 / 结束时间</dt><dd>{{ detail.createdAt || '未知' }} / {{ detail.endedAt || '尚未确认' }}</dd></div>
      </dl>
      <p v-if="detail.task.detail">{{ detail.task.detail }}</p>
      <section aria-label="任务冻结模型快照" class="subsection">
        <h3>任务冻结模型快照</h3>
        <p>按任务提交时快照展示，不据此宣称当前模型就绪。</p>
        <p>Release：{{ detail.task.model.releaseId || '未知' }}</p>
        <p>权重 SHA256：{{ detail.task.model.weightsSha256 || '未知' }}</p>
        <p>架构 / 请求档位：{{ detail.task.model.architecture || '未知' }} / {{ detail.task.model.requestedTier || '未知' }}</p>
        <p>来源许可：{{ detail.task.model.licenseId || '未知' }}；{{ detail.task.model.licenseState === 'approved' ? '已批准快照' : '尚未核验' }}</p>
        <p>类别：{{ detail.task.model.classes?.map(item => `${item.id}: ${item.label}`).join('；') || '未知' }}</p>
        <p v-if="detail.task.model.reason">{{ detail.task.model.reason }}</p>
      </section>
      <section aria-label="逐输入评估记录" class="subsection">
        <h3>逐输入评估记录</h3>
        <p v-if="detail.inputs.length === 0">此快照没有输入记录；不表示已评估或未命中。</p>
        <article v-for="input in detail.inputs" :key="input.id" class="input-record" :data-input-id="input.id">
          <h4>{{ input.ordinal }} · {{ input.displayName || '显示名未知' }} / {{ input.id }}</h4>
          <p role="status">{{ inputHistoryStatus(input, detail) }}</p>
          <p v-if="input.detail">{{ input.detail }}</p>
        </article>
      </section>
      <template v-for="entry in entries" :key="entry.key">
        <ScreeningResults :context="context" :view="entry.resultsView" @view-result="viewResult(entry.intent, $event)" />
      </template>
    </template>
  </section>
</template>

<style scoped>
.task-detail, .subsection { display: grid; gap: 16px; }
.task-detail { padding: 24px; overflow-wrap: anywhere; }
h2, h3, h4, p { margin: 0; }
.muted, dt { color: var(--muted); font-size: 13px; }
dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin: 0; }
dd { margin: 4px 0 0; }
.input-record { display: grid; gap: 8px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; }
</style>
