<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Check, CircleAlert, Filter, Siren, X } from 'lucide-vue-next'
import { alertLabels, api, businessReady, connection, errorText, formatCandidateScore, formatTime, json, localDate, modeLabel } from './api'
import type { Alert, Counts, RecognitionMode } from './api'

const props = defineProps<{ counts: Counts; canReview: boolean }>()
const rows = ref<Alert[]>([])
const status = ref('')
const mode = ref<RecognitionMode | ''>('')
const start = ref('')
const end = ref('')
const listError = ref('')
const error = ref('')
const chosen = ref<Alert | null>(null)
const note = ref('')
const submitting = reactive(new Set<string>())
const busy = computed(() => !!chosen.value && submitting.has(chosen.value.id))
const editable = computed(() => props.canReview && chosen.value?.state === 'pending')
const noteLength = computed(() => [...note.value].length)
const reviewIssue = computed(() => {
  const row = chosen.value
  if (!editable.value || !row) return ''
  if (typeof row.id !== 'string' || !row.id.trim() || !Number.isSafeInteger(row.revision) || row.revision < 1) {
    return '告警编号或版本无效，请重新查询。'
  }
  const latest = rows.value.find(item => item.id === row.id)
  if (latest && (latest.state !== row.state || latest.revision !== row.revision)) return '告警已更新，请关闭后重新查看。'
  if (noteLength.value > 500) return '复核备注最多 500 个字符，首尾空白也计入长度。'
  if (/[\ud800-\udfff]/u.test(note.value)) return '备注中有不完整的字符，请重新输入。'
  // Match Python str.strip() only for the control-character check. Send the original note.
  const body = note.value.replace(/^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu, '')
  if (/[\u0000-\u0008\u000a-\u001f]/u.test(body)) return '备注中间不能包含换行或其他控制字符，可使用空格或制表符。'
  return ''
})
const page = ref(0)
const size = 20
const hasNext = ref(false)
const filters = computed(() => new URLSearchParams([
  ['state', status.value], ['mode', mode.value], ['start', localDate(start.value)], ['end', localDate(end.value)],
].filter(([, value]) => !!value)))
let requestVersion = 0
let dialogVersion = 0
let disposed = false

async function load() {
  const version = ++requestVersion
  listError.value = ''
  if (start.value && end.value && start.value > end.value) {
    listError.value = '结束时间应晚于开始时间'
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
  } catch (err) { if (version === requestVersion) listError.value = errorText(err) }
}

function select(row: Alert | null) {
  dialogVersion++
  chosen.value = row
  note.value = row?.review_note ?? ''
  error.value = ''
}
function filter() { page.value = 0; void load() }
function changePage(delta: number) { page.value += delta; void load() }
async function review(state: 'confirmed' | 'dismissed') {
  const target = chosen.value
  if (!target || !editable.value || busy.value || reviewIssue.value || disposed ||
      !businessReady.value || connection.revalidating || (state !== 'confirmed' && state !== 'dismissed')) return
  const { id, revision } = target
  const version = dialogVersion, draft = note.value, generation = connection.generation
  const currentPage = () => !disposed && generation === connection.generation && businessReady.value && !connection.revalidating
  const currentDialog = () => currentPage() && version === dialogVersion && editable.value && chosen.value === target &&
    target.id === id && target.revision === revision && note.value === draft
  submitting.add(id)
  error.value = ''
  try {
    const updated = await api<Alert>('/api/alerts/' + id + '/review', json('PUT', { state, note: draft, revision }))
    if (currentDialog()) {
      if (updated?.id === id && updated.state === state && updated.revision === revision + 1) select(updated)
      else error.value = '复核结果与提交的告警不一致，请重新查询。'
    }
    // A successful write still affects the list after its dialog has been closed or replaced.
    if (currentPage()) await load()
  } catch (err) { if (currentDialog()) error.value = errorText(err) }
  finally { submitting.delete(id) }
}
watch(() => props.canReview, allowed => { if (!allowed) select(null) }, { flush: 'sync' })
watch(() => JSON.stringify(props.counts), load)
onMounted(load)
onBeforeUnmount(() => { disposed = true; requestVersion++ })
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
  <p v-if="listError" class="feedback error" role="alert">{{ listError }}</p>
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
  <div v-if="chosen" class="modal-overlay" @click.self="select(null)">
    <div class="card modal">
      <div class="section-head"><h2>候选抓拍 · {{ chosen.code }}</h2><button class="icon-button" type="button" title="关闭" @click="select(null)"><X :size="19" /></button></div>
      <div class="modal-body">
        <img class="evidence" :src="'/api/alerts/' + chosen.id + '/image'" :alt="'候选抓拍 ' + chosen.code" />
        <div class="review-meta"><span>{{ formatTime(chosen.created_at) }}</span><strong v-if="chosen.identity_match === true">相似度 {{ formatCandidateScore(chosen.score) }}</strong><strong v-else>候选分数 {{ formatCandidateScore(chosen.score) }}</strong><span>{{ alertLabels[chosen.state] }}</span></div>
        <label><span>复核备注 <small v-if="editable">{{ noteLength }} / 500</small></span>
          <textarea v-model="note" rows="3" :disabled="!editable || busy" :aria-invalid="!!reviewIssue"
            :aria-describedby="reviewIssue || error ? 'review-error' : undefined" /></label>
        <p v-if="reviewIssue || error" id="review-error" class="feedback error" role="alert">{{ reviewIssue || error }}</p>
        <div v-if="editable" class="actions">
          <button class="button" type="button" :disabled="busy || !!reviewIssue" @click="review('dismissed')"><X :size="15" />排除</button>
          <button class="button primary" type="button" :disabled="busy || !!reviewIssue" @click="review('confirmed')"><Check :size="16" />确认候选</button>
        </div>
      </div>
    </div>
  </div>
</template>
