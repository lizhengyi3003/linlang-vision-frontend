<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { knownScreeningCount, matchesScreeningScope, screeningResultOutcome,
  screeningViewState, validScreeningBox } from './screeningTypes'
import type { ScreeningAction, ScreeningContext, ScreeningResultPage, ScreeningView } from './screeningTypes'

const props = defineProps<{ context: ScreeningContext; view: ScreeningView<ScreeningResultPage> }>()
const emit = defineEmits<{ viewResult: [intent: ScreeningAction] }>()
let alive = true
onBeforeUnmount(() => { alive = false })
const viewState = computed(() => screeningViewState(props.context, props.view))
const page = computed(() => ['ready', 'stale'].includes(viewState.value)
  && (props.view.state === 'ready' || props.view.state === 'stale') ? props.view.value : null)
const labels = { not_submitted: '尚未提交任务，无筛查结果', loading: '结果快照读取中', unknown: '结果状态未知',
  blocked: '筛查能力受阻，没有可执行结果', unavailable: '结果服务暂不可用', forbidden: '当前账号无筛查读取权限' }
const outcomeLabels = { hit: '命中', no_hit: '已评估，未命中', error: '评估失败', not_evaluated: '未评估', unknown: '结果待核验' }
const captureLabels = { available: '抓拍引用可用（本组件不加载图像）', missing: '抓拍原图缺失，元数据保留',
  error: '抓拍存储失败，元数据保留', not_created: '未生成抓拍', unknown: '抓拍状态未知' }
const confirmedTotal = computed(() => {
  const value = page.value
  if (viewState.value !== 'ready' || !value || !knownScreeningCount(value.total)) return null
  // Empty/unexecuted snapshots are not evidence of a zero evaluated result set.
  return value.total > 0 || (value.task.progress.coverage === 'complete'
    && knownScreeningCount(value.task.progress.evaluated) && value.task.progress.evaluated > 0)
    ? value.total : null
})
const rows = computed(() => {
  const value = page.value
  const view = props.view
  if (!value || (view.state !== 'ready' && view.state !== 'stale')) return []
  return value.results.filter(result => result.taskId === value.task.id).map(result => ({
    result,
    outcome: screeningResultOutcome(result, value.task.model),
    boxes: result.detections.filter(box => validScreeningBox(result, box)),
    intent: { ...view.scope, action: 'view_result' as const, taskId: value.task.id,
      taskRevision: value.task.revision, resultId: result.id, resultRevision: result.revision },
  }))
})
function requestView(intent: ScreeningAction) {
  const value = page.value
  if (!alive || viewState.value !== 'ready' || !value || !matchesScreeningScope(props.context, intent)
    || value.task.id !== intent.taskId || value.task.revision !== intent.taskRevision
    || !value.results.some(result => result.id === intent.resultId && result.revision === intent.resultRevision
      && result.taskId === intent.taskId)) return
  emit('viewResult', { ...intent })
}
</script>

<template>
  <section class="card screening-results" aria-label="筛查结果" :data-view-state="viewState">
    <h2>筛查结果</h2>
    <p class="muted">只展示传入快照，不读取抓拍、不执行推理、不推送消息。</p>
    <p v-if="!page" role="status">{{ labels[viewState as keyof typeof labels] || '结果状态未知' }}</p>
    <template v-else>
      <p v-if="viewState !== 'ready'" role="status">上次成功快照已过期；当前结果总量未知，不能据旧值判断当前命中。</p>
      <p>任务 {{ page.task.id }} / 修订 {{ page.task.revision }}</p>
      <p>操作者快照：{{ page.task.operator.displayName || '未知' }} / {{ page.task.operator.id || '未知' }}</p>
      <p v-if="confirmedTotal !== null" data-count="results">已确认结果数：{{ confirmedTotal }}</p>
      <p v-else>结果总量未知。</p>
      <p v-if="rows.length === 0" role="status">此快照没有结果行；不表示整个任务未命中。</p>
      <article v-for="row in rows" :key="JSON.stringify(row.intent)" class="result" :data-result-id="row.result.id">
        <h3>结果 {{ row.result.ordinal }} · {{ row.result.id }}</h3>
        <p role="status">{{ viewState !== 'ready' ? '上次快照：' : '' }}{{ outcomeLabels[row.outcome] }}</p>
        <p v-if="row.result.detail">{{ row.result.detail }}</p>
        <p>评估时间：{{ row.result.observedAt || '未知' }}</p>
        <p>固定 Release：{{ row.result.modelReleaseId || '未知' }}</p>
        <p v-if="row.outcome === 'hit'" data-count="boxes">目标框数量：{{ row.result.detections.length }}（不同于命中结果数或抓拍数）</p>
        <p>{{ captureLabels[row.result.capture.state] || '抓拍状态未知' }}</p>
        <p v-if="row.outcome === 'hit' && (row.result.capture.state !== 'available' || !row.result.capture.id)" role="status">命中但抓拍不可用；不能视为未命中，也不能据此推送原件。</p>
        <p v-if="row.result.capture.state === 'available' && !row.result.capture.id">缺少抓拍标识，可用性待核验。</p>
        <div v-if="row.outcome === 'hit'" aria-label="原始帧目标框">
          <p v-if="row.boxes.length">合法坐标基于定向后的完整原帧 {{ row.result.frame?.width }} × {{ row.result.frame?.height }}；无匹配图像，未叠加到图片。</p>
          <table v-if="row.boxes.length">
            <thead><tr><th>类别快照</th><th>置信度</th><th>原帧像素 xyxy</th></tr></thead>
            <tbody><tr v-for="(box, index) in row.boxes" :key="index">
              <td>{{ page.task.model.classes?.find(item => item.id === box.classId)?.label || '类别未知' }}</td>
              <td>{{ box.score }}</td><td data-bbox>{{ box.xyxy.join(', ') }}</td>
            </tr></tbody>
          </table>
          <p v-if="row.boxes.length !== row.result.detections.length">部分或全部框缺少合法原帧尺寸/坐标空间，未显示这些坐标。</p>
        </div>
        <button class="button" type="button" :disabled="viewState !== 'ready'" @click="requestView(row.intent)">查看结果详情</button>
      </article>
      <p v-if="page.hasMore" class="muted">仍有后续分页；此组件不会自动读取。</p>
    </template>
  </section>
</template>

<style scoped>
.screening-results { display: grid; gap: 16px; padding: 24px; }
.screening-results h2, .screening-results h3, .screening-results p { margin: 0; }
.muted { color: var(--muted); font-size: 13px; }
.result { display: grid; gap: 12px; border: 1px solid var(--line); border-radius: 12px; padding: 16px; overflow-wrap: anywhere; }
table { width: 100%; font-size: 13px; text-align: left; border-collapse: collapse; }
td, th { padding: 8px; border-bottom: 1px solid var(--line); }
button { justify-self: start; }
</style>
