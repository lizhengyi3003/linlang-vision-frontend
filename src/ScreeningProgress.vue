<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { fixedScreeningModel, hasScreeningPermission, knownScreeningCount,
  matchesScreeningScope, screeningViewState } from './screeningTypes'
import type { ScreeningAction, ScreeningContext, ScreeningTaskSnapshot, ScreeningView } from './screeningTypes'

const props = defineProps<{ context: ScreeningContext; view: ScreeningView<ScreeningTaskSnapshot> }>()
const emit = defineEmits<{ cancel: [intent: ScreeningAction] }>()
let alive = true
onBeforeUnmount(() => { alive = false })
const viewState = computed(() => screeningViewState(props.context, props.view))
const task = computed(() => ['ready', 'stale'].includes(viewState.value)
  && (props.view.state === 'ready' || props.view.state === 'stale') ? props.view.value : null)
const labels = {
  not_submitted: '尚未提交任务', loading: '任务快照读取中', unknown: '任务状态未知',
  blocked: '能力合同待确认，尚不能执行', unavailable: '任务服务暂不可用', forbidden: '当前账号无筛查读取权限',
}
const taskLabels = { created: '已接受任务', blocked: '执行受阻，尚未执行', queued: '已确认排队', running: '正在运行',
  cancel_requested: '取消已请求，停止待确认', cancelled: '停止待确认', succeeded: '计划已完成', partial: '部分完成', failed: '执行失败' }
const statusText = computed(() => {
  const value = task.value
  if (!value) return ''
  if (value.state === 'cancelled' && value.cancel.state === 'confirmed' && value.cancel.resourcesReleased === true) return '已取消，资源释放已确认'
  return taskLabels[value.state] ?? '任务状态未知'
})
const cancellationText = computed(() => {
  switch (task.value?.cancel.state) {
    case 'not_sent': return '取消命令未发送；不代表已停止。'
    case 'sent_unknown': return '取消命令送达情况未知，停止待确认。'
    case 'requested': return '取消请求已接收，停止待确认。'
    case 'confirmed': return task.value.cancel.resourcesReleased === true ? '资源释放已确认。' : '资源释放尚未确认。'
    default: return ''
  }
})
const fresh = computed(() => viewState.value === 'ready')
const evaluated = computed(() => {
  const progress = task.value?.progress
  return fresh.value && progress && progress.coverage !== 'none'
    && knownScreeningCount(progress.evaluated) && progress.evaluated > 0 ? progress.evaluated : null
})
const percent = computed(() => {
  const value = task.value
  if (!value || evaluated.value === null || !knownScreeningCount(value.progress.planned)
    || value.progress.planned < evaluated.value || value.progress.planned === 0
    || value.inputKind === 'network_camera') return null
  // Terminal success must itself carry complete coverage; no inferred 100%.
  const ratio = evaluated.value / value.progress.planned * 100
  return ratio === 100 && (value.state !== 'succeeded' || value.progress.coverage !== 'complete') ? null : ratio
})
const stats = computed(() => {
  const value = task.value
  if (!value || evaluated.value === null || !fixedScreeningModel(value.model)) return []
  const p = value.progress
  return [
    { key: 'hit', label: '已评估部分命中结果', value: p.hitResults },
    { key: 'no-hit', label: '已评估部分未命中结果', value: p.noHitResults },
    { key: 'boxes', label: '目标框数', value: p.boxes },
    { key: 'captures', label: '抓拍数', value: p.captures },
  ].filter(item => knownScreeningCount(item.value))
})
const fullNoHit = computed(() => fresh.value && task.value?.state === 'succeeded'
  && task.value.progress.coverage === 'complete' && evaluated.value !== null
  && fixedScreeningModel(task.value.model) && task.value.progress.hitResults === 0
  && task.value.progress.noHitResults === evaluated.value)
function canCancel(): boolean {
  const value = task.value
  return alive && fresh.value && !!value && ['created', 'queued', 'running'].includes(value.state)
    && value.cancel.state === 'none' && hasScreeningPermission(props.context, 'screening.cancel')
    && (value.operator.id === props.context.accountId || hasScreeningPermission(props.context, 'screening.cancel_all'))
}
// A rendered alias captures identity, rather than reading a newer task from an old button.
const intents = computed<readonly ScreeningAction[]>(() => {
  const value = task.value
  const view = props.view
  return value && (view.state === 'ready' || view.state === 'stale') ? [{
    ...view.scope, action: 'request_cancel', taskId: value.id, taskRevision: value.revision,
  }] : []
})
const consumed = new Set<string>()
function requestCancel(intent: ScreeningAction) {
  const value = task.value
  if (!canCancel() || !value || !matchesScreeningScope(props.context, intent)
    || value.id !== intent.taskId || value.revision !== intent.taskRevision) return
  const key = JSON.stringify(intent)
  if (consumed.has(key)) return
  consumed.add(key)
  emit('cancel', { ...intent }) // Only a request intent; no local claim that the worker stopped.
}
</script>

<template>
  <section class="card screening-progress" aria-label="筛查任务进度" :data-view-state="viewState">
    <h2>筛查任务进度</h2>
    <p class="boundary">展示合同组件，尚未接入任务服务；本页不会启动筛查。</p>
    <p v-if="!task" role="status">{{ labels[viewState as keyof typeof labels] || '任务状态未知' }}</p>
    <template v-else>
      <p v-if="!fresh" role="status" class="muted">快照已过期，仅供参考；当前进度与计数未知。</p>
      <p role="status">{{ !fresh ? '上次快照：' : '' }}{{ statusText }}</p>
      <dl class="metadata">
        <div><dt>任务编号</dt><dd>{{ task.id }}</dd></div>
        <div><dt>任务修订</dt><dd>{{ task.revision }}</dd></div>
        <div><dt>输入来源</dt><dd>{{ { images: '静态批图', video: '视频抽帧', network_camera: '网络摄像来源' }[task.inputKind] || '未知' }}</dd></div>
        <div><dt>操作者快照</dt><dd>{{ task.operator.displayName || '未知' }} / {{ task.operator.id || '未知' }}</dd></div>
      </dl>
      <p v-if="task.detail" role="note">{{ task.detail }}</p>
      <p v-if="cancellationText" role="status">{{ cancellationText }}</p>
      <div aria-label="任务评估范围">
        <p v-if="evaluated !== null">已实际评估 <strong data-count="evaluated">{{ evaluated }}</strong> 项；覆盖范围：{{ task.progress.coverage === 'complete' ? '完整' : '部分' }}。</p>
        <p v-else>评估数量尚未确认；不能据此判断未命中。</p>
        <progress v-if="percent !== null" :value="percent" max="100" aria-label="已知计划评估进度" />
        <p v-else>总计划或完成比例未知。</p>
        <p v-if="fresh && knownScreeningCount(task.progress.rejected) && task.progress.rejected > 0">输入失败 {{ task.progress.rejected }} 项（不计为已评估）。</p>
        <dl v-if="stats.length" class="metadata">
          <div v-for="stat in stats" :key="stat.key"><dt>{{ stat.label }}</dt><dd :data-count="stat.key">{{ stat.value }}</dd></div>
        </dl>
        <p v-if="fullNoHit" role="status">完整计划已评估，确认未命中。</p>
      </div>
      <details aria-label="任务固定模型快照" open>
        <summary>任务固定模型快照（不代表当前资源就绪）</summary>
        <p>能力：{{ fixedScreeningModel(task.model) ? '已提供冻结能力快照' : task.model.state === 'blocked' ? '受阻' : '未知或尚未核验' }}</p>
        <p v-if="task.model.reason">{{ task.model.reason }}</p>
        <dl class="metadata">
          <div><dt>Release</dt><dd>{{ task.model.releaseId || '未知' }}</dd></div>
          <div><dt>权重 SHA256</dt><dd>{{ task.model.weightsSha256 || '未知' }}</dd></div>
          <div><dt>架构 / 请求档位</dt><dd>{{ task.model.architecture || '未知' }} / {{ task.model.requestedTier || '未知' }}</dd></div>
          <div><dt>来源许可标识</dt><dd>{{ task.model.licenseId || '未知' }}（{{ task.model.licenseState === 'approved' ? '已批准快照' : '尚未批准' }}）</dd></div>
        </dl>
        <p>类别快照：{{ task.model.classes?.map(item => `${item.id}: ${item.label}`).join('；') || '未知' }}</p>
      </details>
      <div v-for="intent in intents" :key="JSON.stringify(intent)">
        <button class="button" type="button" :disabled="!canCancel()" @click="requestCancel(intent)">请求取消任务</button>
        <p class="muted">点击仅发出取消意图；停止状态由服务端资源释放确认。</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.screening-progress { display: grid; gap: 16px; padding: 24px; }
.screening-progress h2, .screening-progress p { margin: 0; }
.boundary, .muted { color: var(--muted); font-size: 13px; }
.metadata { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin: 0; }
.metadata dt { color: var(--muted); font-size: 12px; }
.metadata dd { margin: 4px 0 0; overflow-wrap: anywhere; }
details { display: grid; gap: 12px; }
summary { cursor: pointer; margin-bottom: 12px; }
progress { width: min(100%, 420px); }
</style>
