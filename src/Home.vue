<script setup lang="ts">
import { computed } from 'vue'
import { createHomeEntries } from './homeRoutes'
import type {
  HomeAccessContext, HomeCountsSummary, HomeEntry, HomeRecentAlert,
  HomeRecentSummary, HomeServiceState, HomeUser,
} from './homeTypes'

const props = withDefaults(defineProps<{
  user: HomeUser | null
  authenticated?: boolean
  service?: HomeServiceState
  revalidating?: boolean
  counts?: HomeCountsSummary
  recent?: HomeRecentSummary
  allowSummaryRefresh?: boolean
}>(), { authenticated: false, service: 'unknown', revalidating: false, allowSummaryRefresh: true })
const emit = defineEmits<{
  navigate: [hash: string]
  explain: [entry: HomeEntry]
  refreshSummary: []
}>()
const verified = computed(() => !!props.user && props.authenticated === true && !props.revalidating)
const context = computed<HomeAccessContext>(() => ({
  user: props.user, authenticated: props.authenticated, service: props.service, revalidating: props.revalidating,
}))
const entries = computed(() => createHomeEntries(context.value))
const canReadAlerts = computed(() => verified.value && Array.isArray(props.user?.permissions)
  && props.user.permissions.includes('alerts.read'))
const hasExistingAccess = computed(() => entries.value.some(entry =>
  entry.state === 'available' || entry.state === 'unavailable'))
const groups = [
  { id: 'business', label: '业务入口' },
  { id: 'existing', label: '现有分析与档案' },
  { id: 'management', label: '授权管理功能' },
] as const
const entryLabels = {
  available: '可进入', unsupported: '尚未接入', blocked: '合同待确认',
  forbidden: '无权限', unavailable: '服务暂不可用', unverified: '待核验',
}
const serviceLabels = {
  checking: '服务状态检测中', ready: '业务服务可达',
  offline: 'HOME 服务暂不可达', unknown: '服务状态尚未确认',
}
const summaryLabels: Record<string, string> = {
  not_requested: '摘要尚未请求', loading: '摘要加载中', unknown: '摘要状态尚未确认',
  unavailable: '摘要暂不可用', forbidden: '无权读取摘要', unsupported: '该摘要尚未接入',
  ready: '已取得摘要', stale: '上次成功数据（待刷新）', empty: '暂无候选告警',
}
const validTime = (value: number) => Number.isFinite(value) && value >= 0
  && Number.isFinite(new Date(value * 1000).getTime())
function time(value: number) {
  if (!validTime(value)) return '时间未确认'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(value * 1000)
}
const countsView = computed(() => {
  const source = props.counts
  if (source && (source.state === 'ready' || source.state === 'stale')) {
    if (source.accountId !== props.user?.id) return { state: 'unknown', text: '摘要所属账号尚未确认', data: null, receivedAt: null }
    const values = [source.value?.pending, source.value?.confirmed, source.value?.dismissed]
    if (values.every(value => Number.isSafeInteger(value) && value >= 0) && validTime(source.receivedAt)) {
      const state = source.state === 'stale' || props.service !== 'ready' ? 'stale' : 'ready'
      return { state, text: summaryLabels[state], data: source.value, receivedAt: source.receivedAt }
    }
    return { state: 'unknown', text: '摘要格式尚未确认', data: null, receivedAt: null }
  }
  const state = source?.state ?? 'not_requested'
  return { state, text: summaryLabels[state] ?? summaryLabels.unknown, data: null, receivedAt: null }
})
function validAlert(row: HomeRecentAlert) {
  return row && typeof row.id === 'string' && row.id.length > 0 && typeof row.code === 'string'
    && typeof row.label === 'string' && ['pending', 'confirmed', 'dismissed'].includes(row.state)
    && validTime(row.created_at)
}
const recentView = computed(() => {
  const source = props.recent
  if (source && (source.state === 'ready' || source.state === 'stale' || source.state === 'empty')) {
    if (source.accountId !== props.user?.id) return { state: 'unknown', text: '摘要所属账号尚未确认', rows: null, receivedAt: null }
    const rows = source.state === 'empty' ? [] : source.value
    if (Array.isArray(rows) && rows.every(validAlert) && validTime(source.receivedAt)) {
      const state = source.state === 'stale' || props.service !== 'ready' ? 'stale'
        : rows.length === 0 ? 'empty' : 'ready'
      return { state, text: summaryLabels[state], rows, receivedAt: source.receivedAt }
    }
    return { state: 'unknown', text: '摘要格式尚未确认', rows: null, receivedAt: null }
  }
  const state = source?.state ?? 'not_requested'
  return { state, text: summaryLabels[state] ?? summaryLabels.unknown, rows: null, receivedAt: null }
})
function open(entry: HomeEntry) {
  const current = entries.value.find(item => item.id === entry.id)
  if (current?.state === 'available') emit('navigate', current.hash)
}
function explain(entry: HomeEntry) {
  const current = entries.value.find(item => item.id === entry.id)
  if (current && (current.state === 'unsupported' || current.state === 'blocked')) emit('explain', current)
}
function refreshSummary() {
  if (props.allowSummaryRefresh && canReadAlerts.value && props.service === 'ready') emit('refreshSummary')
}
function openAlerts() {
  const entry = entries.value.find(item => item.id === 'alerts')
  if (entry) open(entry)
}
</script>

<template>
  <section class="home-page" aria-labelledby="home-heading">
    <div class="page-head">
      <div><h1 id="home-heading">业务首页</h1><p>查看当前账号、已接入能力与业务入口。</p></div>
    </div>
    <p v-if="!verified" class="card home-notice" role="status">登录或会话权限尚未确认，请先完成核验。</p>
    <template v-else>
      <section class="card home-identity" aria-label="账号与服务状态">
        <dl>
          <div><dt>{{ service === 'ready' ? '当前账号' : '上次核验账号' }}</dt><dd>{{ user?.username }}</dd></div>
          <div><dt>角色</dt><dd>{{ user?.role }}</dd></div>
          <div><dt>服务状态</dt><dd :data-service="service">{{ serviceLabels[service] }}</dd></div>
        </dl>
        <p v-if="service !== 'ready'" class="home-muted" role="status">业务操作暂不可用，恢复后须重新核验权限。</p>
        <p v-else-if="!hasExistingAccess" class="home-muted" role="status">当前账号尚未分配现有业务权限，请联系管理员。</p>
      </section>
      <section v-for="group in groups.filter(item => entries.some(entry => entry.group === item.id))"
        :key="group.id" class="home-group" :aria-labelledby="'home-group-' + group.id">
        <h2 :id="'home-group-' + group.id">{{ group.label }}</h2>
        <div class="home-grid">
          <article v-for="entry in entries.filter(item => item.group === group.id)" :key="entry.id"
            class="card home-entry" :data-entry="entry.id" :data-state="entry.state">
            <div class="home-entry-title"><h3>{{ entry.label }}</h3><span class="home-state">{{ entryLabels[entry.state] }}</span></div>
            <p class="home-muted">{{ entry.description }}</p>
            <p v-if="entry.reason" :id="'home-reason-' + entry.id" class="home-reason">{{ entry.reason }}</p>
            <div class="home-entry-actions">
              <button class="button" type="button" :disabled="entry.state !== 'available'"
                :aria-describedby="entry.reason ? 'home-reason-' + entry.id : undefined" @click="open(entry)">进入</button>
              <button v-if="entry.state === 'unsupported' || entry.state === 'blocked'" class="text-button"
                type="button" @click="explain(entry)">查看说明</button>
            </div>
          </article>
        </div>
      </section>
      <section v-if="canReadAlerts" class="home-group" aria-labelledby="home-summary-heading">
        <div class="home-summary-head"><h2 id="home-summary-heading">候选告警摘要</h2>
          <button v-if="allowSummaryRefresh" class="button" type="button" :disabled="service !== 'ready'" @click="refreshSummary">刷新摘要</button>
        </div>
        <p class="home-muted">以下为现有候选告警复核信息，不代表四来源任务或人流统计。</p>
        <div class="home-summary-grid">
          <section class="card home-summary" aria-label="候选复核分布" :data-summary-state="countsView.state">
            <h3>候选复核分布</h3><p role="status">{{ countsView.text }}</p>
            <dl v-if="countsView.data" class="home-counts">
              <div><dt>待复核</dt><dd data-metric="pending">{{ countsView.data.pending }}</dd></div>
              <div><dt>已确认</dt><dd data-metric="confirmed">{{ countsView.data.confirmed }}</dd></div>
              <div><dt>已排除</dt><dd data-metric="dismissed">{{ countsView.data.dismissed }}</dd></div>
            </dl>
            <p v-if="countsView.receivedAt !== null" class="home-muted">客户端取得时间 {{ time(countsView.receivedAt) }}</p>
          </section>
          <section class="card home-summary" aria-label="候选告警列表" :data-summary-state="recentView.state">
            <h3>候选告警列表</h3><p role="status">{{ recentView.text }}</p>
            <ul v-if="recentView.rows?.length" class="home-recent">
              <li v-for="row in recentView.rows" :key="row.id">
                <strong>{{ row.label }} · {{ row.code }}</strong><span class="home-muted">告警时间 {{ time(row.created_at) }}</span>
              </li>
            </ul>
            <p v-if="recentView.receivedAt !== null" class="home-muted">客户端取得时间 {{ time(recentView.receivedAt) }}</p>
            <button class="text-button" type="button" :disabled="service !== 'ready'" @click="openAlerts">进入告警复核</button>
          </section>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.home-page, .home-group { display: grid; gap: 16px; }
.home-identity, .home-summary, .home-notice { padding: 20px; }
.home-identity dl, .home-counts { display: flex; flex-wrap: wrap; gap: 24px; }
.home-identity dl { margin: 0; }
.home-identity dt, .home-counts dt { color: var(--muted); font-size: 12px; }
.home-identity dd, .home-counts dd { margin: 6px 0 0; font-weight: 650; overflow-wrap: anywhere; }
.home-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: 14px; }
.home-entry { display: flex; flex-direction: column; gap: 12px; padding: 18px; min-width: 0; }
.home-entry-title, .home-summary-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.home-state { color: var(--muted); font-size: 12px; }
.home-entry[data-state="available"] .home-state { color: var(--teal); }
.home-reason { color: var(--amber); font-size: 12px; }
.home-entry-actions { display: flex; gap: 10px; align-items: center; margin-top: auto; }
.home-muted { color: var(--muted); font-size: 12px; }
.home-summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 14px; }
.home-summary { display: grid; align-content: start; gap: 12px; }
.home-counts { margin: 0; }
.home-counts dd { font-family: var(--mono); font-size: 24px; }
.home-recent { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.home-recent li { display: grid; gap: 5px; overflow-wrap: anywhere; }
</style>
