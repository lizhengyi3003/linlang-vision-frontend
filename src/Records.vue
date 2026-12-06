<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ContactRound, ImagePlus, Plus, RefreshCw, ScanFace, Search, Trash2, X } from 'lucide-vue-next'
import { api as baseApi, businessReady, connection, ensureAvailable, errorText, formatTime, json, modeLabels, RequestScope, uploadBatches } from './api'
import type { ApiOptions } from './api'
import type { RecognitionMode } from './api'

interface RecordItem { id: string; code: string; label: string; notes: string; enabled: boolean; active_revision: number | null; mode: RecognitionMode; updated_at: number }
interface Photo { id: string; filename: string; created_at: number }
interface Job { id: string; mode: RecognitionMode; revision: number; state: string; error: string | null; progress: number; total: number; issues: Record<string, string>; created_at: number }
interface Detail extends RecordItem { photos: Photo[]; jobs: Job[]; photo_limit: number; batch_limit: number }
interface UploadError { filename: string; status: number; detail: string }
interface BatchResult { accepted: { id: string; filename: string }[]; errors: UploadError[] }
const props = defineProps<{ editable: boolean }>()
const scope = new RequestScope()
let confirmedWrites = 0
async function api<T>(path: string, init: ApiOptions = {}): Promise<T> {
  const value = await baseApi<T>(path, { ...init, signal: scope.signal })
  if (!['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase())) confirmedWrites += 1
  return value
}
const listLoaded = ref(false)
const listStale = ref(true)
const detailStale = ref(true)
const updatedAt = ref(0)
let listRequest: Promise<void> | undefined
let detailRequest: { id: string; promise: Promise<void> } | undefined
let detailGeneration = 0
const rows = ref<RecordItem[]>([])
const selected = ref('')
const detail = ref<Detail | null>(null)
const query = ref('')
const error = ref('')
const busy = ref(false)
const mode = ref<'create' | 'edit' | null>(null)
const form = reactive({ code: '', label: '', notes: '', enabled: true, mode: 'face' as RecognitionMode })
const photoPage = ref(0)
const pageSize = 30
const uploadState = ref<{ record: string; total: number; processed: number; added: number; errors: UploadError[] } | null>(null)
const recordUpload = computed(() => uploadState.value?.record === selected.value ? uploadState.value : null)
const issuesByReason = computed(() => {
  const groups = new Map<string, string[]>()
  for (const item of recordUpload.value?.errors ?? []) {
    if (!groups.has(item.detail)) groups.set(item.detail, [])
    groups.get(item.detail)!.push(item.filename)
  }
  return [...groups]
})
const photoPages = computed(() => Math.max(1, Math.ceil((detail.value?.photos.length ?? 0) / pageSize)))
const visiblePhotos = computed(() => detail.value?.photos.slice(photoPage.value * pageSize, (photoPage.value + 1) * pageSize) ?? [])
const states: Record<string, string> = { queued: '排队中', running: '处理中', published: '已发布', failed: '失败', superseded: '已被新版替代' }
let timer: number
const filtered = computed(() => rows.value.filter(row =>
  [row.code, row.label].some(value => value.toLowerCase().includes(query.value.trim().toLowerCase()))))

function readAll(): Promise<void> {
  if (listRequest) return listRequest
  listRequest = (async () => {
    try {
      const value = await api<RecordItem[]>('/api/subjects')
      if (scope.signal.aborted) return
      if (!Array.isArray(value)) throw new Error('档案列表响应格式无效')
      rows.value = value; listLoaded.value = true; listStale.value = false
    } catch (error) { listStale.value = true; throw error }
    finally { listRequest = undefined }
  })()
  return listRequest
}
function open(id: string): Promise<void> {
  if (detailRequest?.id === id) return detailRequest.promise
  const generation = ++detailGeneration
  if (selected.value !== id) { detail.value = null; photoPage.value = 0 }
  selected.value = id
  const promise = (async () => {
    try {
      const data = await api<Detail>('/api/subjects/' + id)
      if (scope.signal.aborted || generation !== detailGeneration || selected.value !== id) return
      if (!data || !Array.isArray(data.photos) || !Array.isArray(data.jobs)) throw new Error('档案详情响应格式无效')
      detail.value = data; detailStale.value = false; updatedAt.value = Date.now() / 1000
      photoPage.value = Math.min(photoPage.value, photoPages.value - 1)
      const index = rows.value.findIndex(row => row.id === id)
      if (index >= 0) rows.value[index] = data
    } catch (error) { if (generation === detailGeneration) detailStale.value = true; throw error }
    finally { if (generation === detailGeneration) detailRequest = undefined }
  })()
  detailRequest = { id, promise }
  return promise
}
async function load() {
  if (!businessReady.value || !connection.visible || connection.revalidating) return
  try {
    await readAll()
    if (selected.value && rows.value.some(row => row.id === selected.value)) await open(selected.value)
    else if (rows.value[0]) await open(rows.value[0].id)
    else { selected.value = ''; detail.value = null }
    error.value = ''
  } catch (err) { if (!scope.signal.aborted) error.value = errorText(err) }
}

function edit(item?: RecordItem) {
  Object.assign(form, item ? { code: item.code, label: item.label, notes: item.notes, enabled: item.enabled, mode: item.mode }
    : { code: '', label: '', notes: '', enabled: true, mode: 'face' })
  mode.value = item ? 'edit' : 'create'
}

async function action(operation: () => Promise<void>) {
  if (busy.value || !ensureAvailable()) return
  confirmedWrites = 0
  busy.value = true
  error.value = ''
  try { await operation() } catch (err) { if (!scope.signal.aborted) error.value = (confirmedWrites ? '已有操作或批次确认成功，请先核对结果，勿重复提交。' : '') + errorText(err) }
  finally { busy.value = false }
}

function save() {
  void action(async () => {
    const base = '/api/subjects'
    const item = mode.value === 'create' ? await api<RecordItem>(base, json('POST', form))
      : await api<RecordItem>(base + '/' + selected.value, json('PUT', form))
    mode.value = null
    await readAll()
    await open(item.id)
  })
}

function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length || !detail.value) return
  const id = selected.value
  let batches: File[][]
  try { batches = uploadBatches(files, detail.value.batch_limit) } catch (err) { error.value = errorText(err); return }
  uploadState.value = { record: id, total: files.length, processed: 0, added: 0, errors: [] }
  const progress = uploadState.value
  void action(async () => {
    try {
      for (const batch of batches) {
        const body = new FormData()
        for (const file of batch) body.append('files', file)
        const result = await api<BatchResult>('/api/subjects/' + id + '/photos/batch', { method: 'POST', body })
        progress.added += result.accepted.length
        progress.errors.push(...result.errors)
        progress.processed += batch.length
      }
    } finally {
      if (selected.value === id && businessReady.value) await open(id).catch(() => undefined)
    }
  })
}

function remove(photo: Photo) {
  if (!window.confirm('删除这张登记照会暂停当前模板，并按剩余照片重建。确定删除？')) return
  const id = selected.value
  void action(async () => {
    await api('/api/subjects/' + id + '/photos/' + photo.id, { method: 'DELETE' })
    if (selected.value === id) await open(id)
  })
}

function removeRecord() {
  const current = detail.value
  if (!current || !window.confirm(
    `确定删除档案“${current.label}”（${current.code}）及其参考图片和模板？历史告警记录会保留。`,
  )) return
  void action(async () => {
    await api('/api/subjects/' + current.id, { method: 'DELETE' })
    selected.value = ''
    detail.value = null
    await readAll()
    if (rows.value[0]) await open(rows.value[0].id)
  })
}

function rebuild() {
  const id = selected.value
  void action(async () => {
    await api('/api/subjects/' + id + '/rebuild', { method: 'POST' })
    if (selected.value === id) await open(id)
  })
}

function choose(id: string) {
  error.value = ''
  if (!ensureAvailable()) return
  void open(id).catch(err => { if (selected.value === id && !scope.signal.aborted) error.value = errorText(err) })
}
onMounted(() => {
  void load()
  timer = window.setInterval(() => {
    if (selected.value && !busy.value && !detailRequest && businessReady.value && connection.visible && !connection.revalidating) {
      void open(selected.value).catch(err => { if (!scope.signal.aborted) error.value = errorText(err) })
    }
  }, 10000)
})
watch(businessReady, ready => { if (!ready) { listStale.value = true; detailStale.value = true; mode.value = null } })
watch(() => connection.refreshVersion, () => { if (businessReady.value && connection.visible) void load() })
onBeforeUnmount(() => { scope.cancel(); detailGeneration += 1; window.clearInterval(timer) })
</script>

<template>
  <div class="page-head">
    <div><h1>识别档案</h1><p>管理人脸和物体参考图片及生效模板。</p></div>
    <button v-if="editable" class="button primary" type="button" @click="edit()"><Plus :size="17" />新建档案</button>
  </div>
  <p v-if="listStale || detailStale" class="stale-note" role="status">{{ listLoaded ? "档案数据待刷新；保留上次结果" : "档案数据尚未加载" }}<span v-if="updatedAt"> · {{ formatTime(updatedAt) }}</span></p>
  <p v-if="error && !mode" class="feedback error" role="alert">{{ error }}</p>
  <div class="record-layout">
    <section class="card record-list">
      <label class="search-control"><Search :size="17" /><input v-model="query" placeholder="搜索档案编号或别名" aria-label="搜索档案" /></label>
      <div v-if="listLoaded && !listStale && !filtered.length" class="empty"><ContactRound :size="28" /><span>{{ query ? '暂无匹配档案' : '暂无人员档案' }}</span></div>
      <button v-for="row in filtered" :key="row.id" type="button" :class="{ selected: selected === row.id }"
        @click="choose(row.id)">
        <span class="avatar"><ContactRound :size="17" /></span>
        <span class="record-name"><b>{{ row.label }}</b><small>{{ row.code }} · {{ modeLabels[row.mode] }}</small></span>
        <span class="status-dot" :class="{ green: row.enabled && row.active_revision }" :title="row.enabled ? '档案启用' : '档案停用'"></span>
      </button>
    </section>
    <section v-if="detail" class="card record-detail">
      <div class="section-head">
        <div><h2>{{ detail.label }}</h2><p class="dim mono">{{ detail.code }}</p></div>
        <div v-if="editable" class="record-actions">
          <button class="button" type="button" :disabled="busy" @click="edit(detail)">编辑档案</button>
          <button class="button danger-button" type="button" :disabled="busy" @click="removeRecord"><Trash2 :size="15" />删除档案</button>
        </div>
      </div>
      <div class="record-body">
        <div class="record-summary">
          <div><span>档案状态</span><b :class="detail.enabled ? 'positive' : 'dim'">{{ detail.enabled ? '启用' : '已停用' }}</b></div>
          <div><span>识别模式</span><b>{{ modeLabels[detail.mode] }}</b></div>
          <div><span>生效模板</span><b>{{ detail.active_revision ? 'V' + detail.active_revision : '待构建' }}</b></div>
          <div><span>更新于</span><b>{{ formatTime(detail.updated_at) }}</b></div>
        </div>
        <p v-if="detail.notes" class="notes">{{ detail.notes }}</p>
        <div class="subhead"><h3>参考图片 <small>{{ detail.photos.length }} / {{ detail.photo_limit }}</small></h3>
          <label v-if="editable" class="button upload-button" :class="{ disabled: busy }">
            <ImagePlus :size="16" />批量上传
            <input type="file" accept="image/jpeg,image/png" multiple :disabled="busy" @change="upload" />
          </label>
        </div>
        <div v-if="recordUpload" class="feedback upload-summary" role="status">
          <span>已处理 {{ recordUpload.processed }} / {{ recordUpload.total }} 张，新增 {{ recordUpload.added }} 张。</span>
          <progress v-if="busy && recordUpload.processed < recordUpload.total" :value="recordUpload.processed" :max="recordUpload.total" />
          <details v-for="[reason, names] in issuesByReason" :key="reason">
            <summary>{{ names.length }} 张 · {{ reason }}</summary>
            <p>{{ names.join('、') }}</p>
          </details>
        </div>
        <p v-if="!detail.photos.length" class="feedback">
          {{ detail.mode === 'face' ? '至少上传 3 张不同的单人正脸照片。' : '至少上传 3 张同一物体或角色的不同参考图片，尽量裁切到目标。' }}
        </p>
        <div v-else class="photo-grid">
          <figure v-for="photo in visiblePhotos" :key="photo.id">
            <img v-if="businessReady && connection.visible && !connection.revalidating" :src="'/api/subjects/' + detail.id + '/photos/' + photo.id" :alt="photo.filename" loading="lazy" />
            <figcaption :title="photo.filename">{{ photo.filename }}</figcaption>
            <button v-if="editable" class="icon-button remove-photo" type="button" :title="'删除 ' + photo.filename" :disabled="busy"
              @click="remove(photo)"><Trash2 :size="15" /></button>
          </figure>
        </div>
        <div v-if="photoPages > 1" class="pagination">
          <button class="button" type="button" :disabled="photoPage === 0" @click="photoPage--">上一页</button>
          <span>{{ photoPage + 1 }} / {{ photoPages }} 页</span>
          <button class="button" type="button" :disabled="photoPage + 1 === photoPages" @click="photoPage++">下一页</button>
        </div>
        <div class="subhead"><h3><ScanFace :size="16" />模板更新记录</h3>
          <button v-if="editable" class="button" type="button" :disabled="busy || !detail.photos.length" @click="rebuild"><RefreshCw :size="15" />重新构建</button>
        </div>
        <p v-if="!detail.jobs.length" class="feedback">暂无模板任务。</p>
        <div v-else class="job-list">
          <div v-for="job in detail.jobs" :key="job.id" class="job">
            <div><b>V{{ job.revision }}</b><span>{{ modeLabels[job.mode] }}</span><span>{{ formatTime(job.created_at) }}</span>
              <span class="status-tag" :class="job.state === 'published' ? 'good' : job.state === 'failed' ? 'danger' : 'muted'">{{ states[job.state] }}</span>
              <small v-if="job.total">{{ job.progress }} / {{ job.total }}</small></div>
            <progress v-if="job.state === 'running' && job.total" :value="job.progress" :max="job.total" />
            <p v-if="job.error" class="negative">{{ job.error }}</p>
            <details v-if="Object.keys(job.issues).length">
              <summary>{{ Object.keys(job.issues).length }} 张图片未通过处理</summary>
              <p v-for="(issue, photoId) in job.issues" :key="photoId">{{ detail.photos.find(photo => photo.id === photoId)?.filename ?? '参考图片' }} · {{ issue }}</p>
            </details>
          </div>
        </div>
      </div>
    </section>
    <div v-else class="card empty record-empty"><ContactRound :size="34" /><strong>{{ !listLoaded ? "档案数据暂不可用或尚在加载" : "选择人员档案" }}</strong></div>
  </div>
  <div v-if="mode && props.editable" class="modal-overlay" @click.self="mode = null">
    <form class="card modal" @submit.prevent="save">
      <div class="section-head"><h2>{{ mode === 'create' ? '新建档案' : '编辑档案' }}</h2>
        <button type="button" class="icon-button" title="关闭" @click="mode = null"><X :size="19" /></button></div>
      <div class="modal-body">
        <label>档案编号<input v-model.trim="form.code" :disabled="mode === 'edit'" required maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9_\-]*" placeholder="例如 DEMO-01" /></label>
        <label>别名<input v-model.trim="form.label" required maxlength="80" /></label>
        <label>识别模式<select v-model="form.mode" aria-label="识别模式">
          <option value="face">人脸识别</option><option value="object">物体识别</option>
        </select></label>
        <p v-if="mode === 'edit' && form.mode !== detail?.mode" class="dim">保存后会用已有图片重新构建所选模式的模板。</p>
        <label>备注<textarea v-model="form.notes" rows="3" maxlength="2000" /></label>
        <label class="check"><input v-model="form.enabled" type="checkbox" />启用档案</label>
        <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
        <button class="button primary" :disabled="busy">保存档案</button>
      </div>
    </form>
  </div>
</template>
