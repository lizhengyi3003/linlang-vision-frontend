<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Check, CircleAlert, Filter, Siren, X } from 'lucide-vue-next'
import { alertLabels, api, errorText, formatCandidateScore, formatTime, json, localDate, modeLabel } from './api'
import type { Alert, Counts, RecognitionMode } from './api'

const props = defineProps<{ counts: Counts; canReview: boolean }>()
const rows = ref<Alert[]>([])
const status = ref('')
const mode = ref<RecognitionMode | ''>('')
const start = ref('')
const end = ref('')
const error = ref('')
const chosen = ref<Alert | null>(null)
const note = ref('')
const busy = ref(false)
const page = ref(0)
const size = 20
const hasNext = ref(false)
const filters = computed(() => new URLSearchParams([
  ['state', status.value], ['mode', mode.value], ['start', localDate(start.value)], ['end', localDate(end.value)],
].filter(([, value]) => !!value)))
let requestVersion = 0

async function load() {
  const version = ++requestVersion
  error.value = ''
  if (start.value && end.value && start.value > end.value) {
    error.value = '结束时间应晚于开始时间'
    return
  }
  const query = new URLSearchParams(filters.value)
  query.set('offset', String(page.value * size))
  query.set('limit', String(size + 1))
  try {
    const data = await api<Alert[]>('/api/alerts?' + query)
    if (version !== requestVersion) return
    hasNext.value = data.length > size
    rows.value = data.slice(0, size)
  } catch (err) { if (version === requestVersion) error.value = errorText(err) }
}

function select(row: Alert) { chosen.value = row; note.value = row.review_note }
function filter() { page.value = 0; void load() }
function changePage(delta: number) { page.value += delta; void load() }
async function review(state: string) {
  if (!chosen.value) return
  busy.value = true
  error.value = ''
  try {
    chosen.value = await api<Alert>('/api/alerts/' + chosen.value.id + '/review', json('PUT', { state, note: note.value, revision: chosen.value.revision }))
    await load()
  } catch (err) { error.value = errorText(err) }
  finally { busy.value = false }
}
watch(() => JSON.stringify(props.counts), load)
onMounted(load)
</script>

<template>
  <div class="page-head"><div><h1>告警复核</h1><p>查看候选抓拍，并记录人工复核结论。</p></div></div>
  <div class="alert-summary">
    <button v-for="(label, key) in alertLabels" :key="key" type="button" class="card alert-stat"
      :class="{ selected: status === key }" @click="status = status === key ? '' : key; filter()">
      <span :class="'signal ' + key"></span>{{ label }}<b>{{ counts[key as keyof Counts] }}</b>
    </button>
  </div>
  <form class="card filters" @submit.prevent="filter">
    <h2><Filter :size="16" />筛选</h2>
    <label>开始时间<input v-model="start" type="datetime-local" /></label>
    <label>结束时间<input v-model="end" type="datetime-local" /></label>
    <label>复核状态<select v-model="status"><option value="">全部状态</option>
      <option v-for="(label, key) in alertLabels" :key="key" :value="key">{{ label }}</option></select></label>
    <label>识别模式<select v-model="mode"><option value="">全部模式</option>
      <option value="face">人脸识别</option><option value="object">物体识别</option></select></label>
    <button class="button primary">查询</button>
  </form>
  <p v-if="error && !chosen" class="feedback error" role="alert">{{ error }}</p>
  <section class="card">
    <div class="section-head"><div class="section-title"><Siren :size="18" /><h2>候选告警</h2></div></div>
    <div v-if="!rows.length" class="empty"><CircleAlert :size="28" /><strong>暂无符合条件的告警</strong></div>
    <div v-else class="table-scroll"><table><thead><tr><th>候选档案</th><th>告警时间</th><th>候选分数</th><th>复核状态</th><th>操作</th></tr></thead>
      <tbody><tr v-for="row in rows" :key="row.id"><td><strong>{{ row.code }}</strong><span class="secondary">{{ row.label }} · {{ modeLabel(row.mode) }}</span></td>
        <td>{{ formatTime(row.created_at) }}</td><td class="mono">{{ formatCandidateScore(row.score) }}</td>
        <td><span class="status-tag" :class="row.state === 'pending' ? 'amber' : row.state === 'confirmed' ? 'good' : 'muted'">{{ alertLabels[row.state] }}</span></td>
        <td><button class="text-button" type="button" @click="select(row)">查看抓拍</button></td></tr></tbody></table></div>
    <div v-if="page || hasNext" class="pagination"><button class="button" :disabled="page === 0" @click="changePage(-1)">上一页</button>
      <span>第 {{ page + 1 }} 页</span><button class="button" :disabled="!hasNext" @click="changePage(1)">下一页</button></div>
  </section>
  <div v-if="chosen" class="modal-overlay" @click.self="chosen = null">
    <div class="card modal">
      <div class="section-head"><h2>候选抓拍 · {{ chosen.code }}</h2><button class="icon-button" type="button" title="关闭" @click="chosen = null"><X :size="19" /></button></div>
      <div class="modal-body">
        <img class="evidence" :src="'/api/alerts/' + chosen.id + '/image'" :alt="'候选抓拍 ' + chosen.code" />
        <div class="review-meta"><span>{{ formatTime(chosen.created_at) }}</span><strong v-if="chosen.identity_match === true">相似度 {{ formatCandidateScore(chosen.score) }}</strong><strong v-else>候选分数 {{ formatCandidateScore(chosen.score) }}</strong><span>{{ alertLabels[chosen.state] }}</span></div>
        <label>复核备注<textarea v-model="note" rows="3" maxlength="1000" :disabled="chosen.state !== 'pending' || !canReview" /></label>
        <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
        <div v-if="chosen.state === 'pending' && canReview" class="actions">
          <button class="button" type="button" :disabled="busy" @click="review('dismissed')"><X :size="15" />排除</button>
          <button class="button primary" type="button" :disabled="busy" @click="review('confirmed')"><Check :size="16" />确认候选</button>
        </div>
      </div>
    </div>
  </div>
</template>
