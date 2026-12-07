<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { knownScreeningCount } from './screeningTypes'
import type { ScreeningContext, ScreeningView } from './screeningTypes'
import { historyTaskAssessment, historyTaskStatus, historyViewState,
  makeHistoryIntent, matchesHistoryIntent } from './screeningHistoryTypes'
import type { ScreeningHistoryIntent, ScreeningHistoryPage, ScreeningHistoryQuery } from './screeningHistoryTypes'

const props = defineProps<{ context: ScreeningContext; query: ScreeningHistoryQuery; view: ScreeningView<ScreeningHistoryPage> }>()
const emit = defineEmits<{ nextPage: [intent: ScreeningHistoryIntent]; viewTask: [intent: ScreeningHistoryIntent] }>()
let alive = true
onBeforeUnmount(() => { alive = false })
const state = computed(() => historyViewState(props.context, props.view, props.query))
const page = computed(() => ['ready', 'stale'].includes(state.value)
  && (props.view.state === 'ready' || props.view.state === 'stale') ? props.view.value : null)
const messages = { not_submitted: '尚未读取历史', loading: '历史快照读取中', unknown: '历史快照或读取归属尚未确认',
  blocked: '历史能力尚未接入', unavailable: '历史服务暂不可用', forbidden: '当前账号无筛查历史读取权限' }
const total = computed(() => {
  const value = page.value
  return state.value === 'ready' && value && knownScreeningCount(value.total)
    && value.total >= value.items.length ? value.total : null
})
const entries = computed(() => {
  const value = page.value, view = props.view
  if (!value || (view.state !== 'ready' && view.state !== 'stale')) return []
  return [{
    key: JSON.stringify(makeHistoryIntent(view.scope, value.snapshot, 'next_page')),
    next: { ...makeHistoryIntent(view.scope, value.snapshot, 'next_page'), nextCursor: value.nextCursor ?? undefined },
    rows: value.items.map(item => ({ item, intent: {
      ...makeHistoryIntent(view.scope, value.snapshot, 'view_task'), taskId: item.task.id, taskRevision: item.task.revision,
    } })),
  }]
})
function canRequestNext(): boolean {
  const value = page.value
  return alive && state.value === 'ready' && !!value && value.hasMore === true
    && typeof value.nextCursor === 'string' && value.nextCursor.trim().length > 0 && value.nextCursor !== value.snapshot.cursor
}
function nextPage(intent: ScreeningHistoryIntent) {
  const value = page.value
  if (!canRequestNext() || !value || !matchesHistoryIntent(props.context, value.snapshot, intent)
    || intent.nextCursor !== value.nextCursor) return
  emit('nextPage', { ...intent })
}
function viewTask(intent: ScreeningHistoryIntent) {
  const value = page.value
  if (!alive || state.value !== 'ready' || !value || !matchesHistoryIntent(props.context, value.snapshot, intent)
    || !value.items.some(item => item.task.id === intent.taskId && item.task.revision === intent.taskRevision)) return
  emit('viewTask', { ...intent })
}
</script>

<template>
  <section class="card screening-history" aria-label="筛查任务历史" :data-history-state="state">
    <h2>筛查任务历史</h2>
    <p class="muted">已授权的系统共享历史，只读展示；尚未接入历史服务，不会自动读取或启动任务。</p>
    <p v-if="!page" role="status">{{ messages[state as keyof typeof messages] || '历史状态未知' }}</p>
    <template v-else>
      <p v-if="state === 'stale'" role="status">上次成功快照已过期；当前历史与总量未知。</p>
      <p>筛选快照：{{ page.filterDisplay || '未提供显示说明' }}</p>
      <p>快照 {{ page.snapshot.id }} / 序列 {{ page.snapshot.sequence }}</p>
      <p v-if="total !== null" data-history-total>该筛选已确认总量：{{ total }}</p>
      <p v-else>该筛选总量未知；本页条数不代表系统总量。</p>
      <template v-for="entry in entries" :key="entry.key">
        <p v-if="entry.rows.length === 0" role="status">{{ state === 'ready' ? '本次成功分页暂无任务。' : '上次成功分页为空，当前是否为空未知。' }}</p>
        <article v-for="row in entry.rows" :key="JSON.stringify(row.intent)" class="history-row" :data-history-task="row.item.task.id">
          <h3>{{ row.item.task.id }}</h3>
          <p role="status">{{ state === 'stale' ? '上次快照：' : '' }}{{ historyTaskStatus(row.item.task) }}</p>
          <p>{{ historyTaskAssessment(row.item.task) }}</p>
          <dl>
            <div><dt>操作者显示快照</dt><dd>{{ row.item.task.operator.displayName || '未知' }} / {{ row.item.task.operator.id || '未知' }}</dd></div>
            <div><dt>来源显示快照</dt><dd>{{ row.item.sourceDisplay || '未知' }}</dd></div>
            <div><dt>创建 / 结束时间</dt><dd>{{ row.item.createdAt || '未知' }} / {{ row.item.endedAt || '尚未确认' }}</dd></div>
            <div><dt>固定模型 Release</dt><dd>{{ row.item.task.model.releaseId || '未知' }}</dd></div>
          </dl>
          <button class="button" type="button" :disabled="state !== 'ready'" @click="viewTask(row.intent)">查看任务详情</button>
        </article>
        <button class="button" type="button" :disabled="!canRequestNext()" @click="nextPage(entry.next)">查看下一页</button>
        <p v-if="page.hasMore === true && !canRequestNext()" class="muted">下一页游标或当前服务尚未确认。</p>
        <p v-else-if="page.hasMore === null" class="muted">是否存在后续分页尚未确认。</p>
        <p v-else-if="page.hasMore === false" class="muted">此快照已确认没有后续分页。</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.screening-history { display: grid; gap: 16px; padding: 24px; }
h2, h3, p { margin: 0; }
.muted, dt { color: var(--muted); font-size: 13px; }
.history-row { display: grid; gap: 12px; padding: 16px; border: 1px solid var(--line); border-radius: 12px; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin: 0; }
dd { margin: 4px 0 0; }
button { justify-self: start; }
</style>
