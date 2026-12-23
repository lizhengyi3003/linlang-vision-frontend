<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Activity, Aperture, ArrowDownRight, Camera as CameraIcon, ChevronRight, CircleAlert, Clock4, Gauge,
  History, ImagePlus, Play, Plus, Radio, ScanFace, Siren, Square, VideoOff, X,
} from 'lucide-vue-next'
import { api as baseApi, apiBlob, businessReady, connection, ensureAvailable, errorText, formatCandidateScore, formatTime, json, localDate, modeLabel, modeLabels, RequestScope, stateLabels } from './api'
import type { ApiOptions } from './api'
import type { Alert, Camera, Counts, RecognitionMode } from './api'
import type { CameraControl } from './camera'
import { newSubjectDraft, subjectPayload, usePersonnelDictionaries } from './personnel'
import SubjectFields from './SubjectFields.vue'

interface RecordOption { id: string; code: string; label: string; mode: RecognitionMode }
const props = defineProps<{ camera: Camera | null; counts: Counts | null; canPublish: boolean; canEnroll: boolean; control: CameraControl; liveFresh: boolean }>()
const emit = defineEmits<{ 'open-alerts': [] }>()
const scope = new RequestScope()
const api = <T,>(path: string, init: ApiOptions = {}) => baseApi<T>(path, { ...init, signal: init.signal ?? scope.signal })
const recentLoaded = ref(false)
const recentStale = ref(true)
const recentError = ref('')
const recentUpdated = ref(0)
let alertsRequest: Promise<void> | undefined
let historyGeneration = 0
let historyController: AbortController | undefined
const imageSource = ref('')
const previewCamera = ref<Camera | null>(null)
const previewError = ref('')
let previewTimer: number | undefined
let previewController: AbortController | undefined
let previewGeneration = 0
let previewBusy = false
let lastPreviewStart = -Infinity
let lastPreviewVersion = -1
const recent = ref<Alert[]>([])
const history = ref<{ id: string; state: string; created_at: number;
  metrics: { mode?: RecognitionMode | 'unknown' | (string & {}); processed?: number; fps?: number | null; dropped?: number | null; p95_ms?: number | null } }[]>([])
const selection = ref<'live' | 'history'>('live')
const historyError = ref('')
const historyStart = ref('')
const historyEnd = ref('')
const modeError = ref('')
const changingMode = ref(false)
const enrollOpen = ref(false)
const enrollBusy = ref(false)
const enrollError = ref('')
const enrollMessage = ref('')
const enrollMode = ref<'existing' | 'new'>('existing')
const enrollRecords = ref<RecordOption[]>([])
const selectedRecord = ref('')
const newRecord = ref(newSubjectDraft())
const dictionaries = usePersonnelDictionaries(() => props.canEnroll && enrollOpen.value && enrollMode.value === 'new')
const activeMode = computed(() => props.camera?.mode === 'face' || props.camera?.mode === 'object' ? props.camera.mode : undefined)
const detections = computed(() => previewCamera.value?.detections ?? previewCamera.value?.faces ?? [])
const online = computed(() => businessReady.value && props.liveFresh && props.camera?.state === 'online')
const previewWanted = computed(() => online.value && connection.visible && !connection.revalidating && selection.value === 'live')
const modelState = computed(() => connection.phase === 'ready' && activeMode.value ? connection.status.models[activeMode.value] : 'unknown')
const session = computed(() => online.value ? props.camera : props.camera?.last_session)
const range = computed(() => {
  const source = props.camera
  return source?.size.length === 2 ? source.size[0] + ' × ' + source.size[1] : '1280 × 720'
})
const total = computed(() => props.counts ? Object.values(props.counts).reduce((a, b) => a + b, 0) : 0)
const metrics = computed(() => [
  { label: '分析帧率', value: online.value ? props.camera?.fps == null ? '—' : props.camera.fps.toFixed(1) : '—',
    unit: 'FPS', icon: Activity, accent: 'teal', note: '最近 10 秒' },
  { label: '分析延迟', value: props.liveFresh ? session.value?.p95_ms ?? '—' : '—', unit: 'ms', icon: Gauge, accent: 'blue', note: '会话 P95' },
  { label: '掉帧', value: props.liveFresh ? session.value?.dropped ?? '—' : '—', unit: '帧', icon: ArrowDownRight, accent: 'violet', note: '当前或最近会话' },
  ...(props.counts ? [{ label: '待复核告警', value: props.liveFresh ? props.counts.pending : '—', unit: '条',
    icon: Siren, accent: 'amber', note: props.liveFresh ? '历史共 ' + total.value + ' 条' : '数据待刷新' }] : []),
])

function loadAlerts(): Promise<void> {
  if (alertsRequest) return alertsRequest
  if (!props.counts || !businessReady.value || !connection.visible || connection.revalidating) return Promise.resolve()
  alertsRequest = (async () => {
    try {
      const rows = await api<Alert[]>('/api/alerts?limit=5')
      if (scope.signal.aborted) return
      if (!Array.isArray(rows)) throw new Error('告警响应格式无效')
      recent.value = rows; recentLoaded.value = true; recentStale.value = false; recentError.value = ''; recentUpdated.value = Date.now() / 1000
    } catch (error) { if (!scope.signal.aborted) { recentStale.value = true; recentError.value = errorText(error) } }
    finally { alertsRequest = undefined }
  })()
  return alertsRequest
}
function stopPreview() {
  previewGeneration += 1; window.clearInterval(previewTimer); previewTimer = undefined
  previewController?.abort(); previewController = undefined; previewBusy = false
  if (imageSource.value) URL.revokeObjectURL(imageSource.value)
  imageSource.value = ''; previewCamera.value = null; lastPreviewVersion = -1
}
async function loadPreview() {
  const source = props.camera
  if (!previewWanted.value || !source || previewBusy || source.frame_version === lastPreviewVersion || Date.now() - lastPreviewStart < 1000) return
  previewBusy = true; lastPreviewStart = Date.now()
  const generation = previewGeneration
  const controller = new AbortController(); previewController = controller
  const snapshot = { ...source, detections: source.detections?.map(item => ({ ...item, box: item.box?.slice() })), faces: source.faces?.map(item => ({ ...item, box: item.box?.slice() })) }
  try {
    const blob = await apiBlob('/api/camera/frame?v=' + source.frame_version, { signal: controller.signal })
    if (generation !== previewGeneration || !previewWanted.value || !blob.size) return
    const url = URL.createObjectURL(blob)
    if (imageSource.value) URL.revokeObjectURL(imageSource.value)
    imageSource.value = url; previewCamera.value = snapshot; previewError.value = ''; lastPreviewVersion = source.frame_version
  } catch (error) { if (generation === previewGeneration) previewError.value = errorText(error) }
  finally { if (generation === previewGeneration) { previewBusy = false; previewController = undefined } }
}

async function loadHistory() {
  if (!ensureAvailable()) return
  historyController?.abort(); historyController = new AbortController()
  const generation = ++historyGeneration
  selection.value = 'history'
  historyError.value = ''
  if (historyStart.value && historyEnd.value && historyStart.value > historyEnd.value) {
    historyError.value = '结束时间应晚于开始时间'
    return
  }
  const query = new URLSearchParams()
  if (historyStart.value) query.set('start', localDate(historyStart.value))
  if (historyEnd.value) query.set('end', localDate(historyEnd.value))
  try {
    const rows = await api<typeof history.value>('/api/camera/history?' + query, { signal: historyController.signal })
    if (generation === historyGeneration && !scope.signal.aborted) history.value = rows
  } catch (error) { if (generation === historyGeneration && !scope.signal.aborted) historyError.value = errorText(error) }
}

function faceStyle(box: number[]) {
  const [width, height] = previewCamera.value?.size ?? [1280, 720]
  return { left: 100 * box[0] / width + '%', top: 100 * box[1] / height + '%',
           width: 100 * (box[2] - box[0]) / width + '%', height: 100 * (box[3] - box[1]) / height + '%' }
}

function selectCamera(event: Event) {
  void props.control.selectDevice((event.target as HTMLSelectElement).value)
}

async function chooseMode(mode: RecognitionMode) {
  if (!ensureAvailable() || changingMode.value || activeMode.value === mode) return
  modeError.value = ''
  changingMode.value = true
  try { await api('/api/camera/mode', json('PUT', { mode })) }
  catch (error) { modeError.value = errorText(error) }
  finally { changingMode.value = false }
}

async function openLiveAdd() {
  if (!ensureAvailable() || !online.value) return
  enrollError.value = ''
  enrollMessage.value = ''
  enrollOpen.value = true
  newRecord.value = newSubjectDraft(undefined, activeMode.value)
  enrollMode.value = 'existing'
  try {
    enrollRecords.value = await api<RecordOption[]>('/api/subjects')
    if (!enrollRecords.value.some(row => row.id === selectedRecord.value)) {
      selectedRecord.value = enrollRecords.value[0]?.id ?? ''
    }
  } catch (error) {
    enrollError.value = errorText(error)
  }
}

async function currentFrame(): Promise<File> {
  if (!props.camera || !online.value) throw new Error('摄像头当前未连接')
  const blob = await apiBlob('/api/camera/frame?v=' + props.camera.frame_version, { signal: scope.signal })
  if (!blob.size) throw new Error('当前没有可用画面')
  return new File([blob], '实时抓拍-' + Date.now() + '.jpg', { type: 'image/jpeg' })
}

async function saveLiveAdd() {
  if (enrollBusy.value || !ensureAvailable() || !online.value) return
  enrollBusy.value = true
  enrollError.value = ''
  enrollMessage.value = ''
  let created: RecordOption | null = null
  try {
    const payload = enrollMode.value === 'new' ? subjectPayload(newRecord.value, false, dictionaries.ready.value) : null
    const file = await currentFrame()
    let recordId = selectedRecord.value
    if (enrollMode.value === 'new') {
      created = await api<RecordOption>('/api/subjects', json('POST', payload!))
      recordId = created.id
    }
    if (!recordId) throw new Error('请先选择识别档案')
    const body = new FormData()
    body.append('file', file)
    await api('/api/subjects/' + recordId + '/photos', { method: 'POST', body })
    enrollMessage.value = '实时照片已添加到识别档案。'
    enrollOpen.value = false
  } catch (error) {
    enrollError.value = created
      ? '档案已创建，图片保存未完成或结果未确认：' + errorText(error)
      : errorText(error)
  } finally {
    if (created) {
      try { enrollRecords.value = await api<RecordOption[]>('/api/subjects') }
      catch { /* Keep the saved result message visible if the list refresh fails. */ }
      selectedRecord.value = created.id
      enrollMode.value = 'existing'
    }
    enrollBusy.value = false
  }
}

watch(() => JSON.stringify(props.counts), () => { void loadAlerts() })
watch(() => connection.refreshVersion, () => { if (businessReady.value && connection.visible) { void loadAlerts(); if (selection.value === 'history') void loadHistory() } })
watch(businessReady, value => { if (!value) { recentStale.value = true; enrollOpen.value = false } })
watch(previewWanted, wanted => {
  stopPreview()
  if (wanted) { void loadPreview(); previewTimer = window.setInterval(() => { void loadPreview() }, 1000) }
}, { immediate: true })
watch(() => props.camera?.frame_version, () => { void loadPreview() })
onMounted(() => { void loadAlerts() })
onBeforeUnmount(() => { scope.cancel(); historyGeneration += 1; historyController?.abort(); stopPreview() })
</script>

<template>
  <div class="page-head">
    <div><h1>实时总览</h1><p>监控笔记本摄像头、推理状态和待复核告警。</p></div>
    <div class="mode-controls">
      <div v-if="canPublish" class="segmented" role="group" aria-label="实时识别模式">
        <button v-for="item in (['face', 'object'] as const)" :key="item" type="button"
          :class="{ selected: activeMode === item }" :aria-pressed="activeMode === item" :disabled="changingMode"
          @click="chooseMode(item)">{{ modeLabels[item] }}</button>
      </div>
      <span v-else class="status-tag">{{ modeLabel(activeMode) }}</span>
      <div class="status-tag" :class="modelState === 'ready' ? 'good' : modelState === 'error' ? 'danger' : 'muted'">
        <span class="status-dot"></span> 推理服务{{ stateLabels[modelState] }}
      </div>
    </div>
  </div>
  <p v-if="modeError" class="feedback error" role="alert">{{ modeError }}</p>
  <div class="metrics">
    <div v-for="metric in metrics" :key="metric.label" class="card metric">
      <div class="metric-top"><span>{{ metric.label }}</span><span class="metric-icon" :class="metric.accent"><component :is="metric.icon" :size="17" /></span></div>
      <div class="metric-value">{{ metric.value }}<small>{{ metric.unit }}</small></div>
      <div class="metric-note">{{ metric.note }}</div>
    </div>
  </div>
  <div class="dashboard-grid" :class="{ 'without-alerts': !counts && !canEnroll }">
    <section class="card feed">
      <div class="section-head feed-head">
        <div class="section-title"><CameraIcon :size="18" /><h2>摄像头画面</h2></div>
        <div class="segmented">
          <button type="button" :class="{ selected: selection === 'live' }" @click="selection = 'live'">实时</button>
          <button type="button" :class="{ selected: selection === 'history' }" @click="loadHistory">运行历史</button>
        </div>
      </div>
      <template v-if="selection === 'live'">
        <div class="feed-body">
          <div class="video-frame" :class="{ 'is-live': online }">
            <img v-if="online && imageSource" class="live-image" :src="imageSource" alt="实时摄像头画面（预览最高每秒一帧）" />
            <template v-if="online && imageSource && previewCamera">
              <div v-for="(face, index) in detections.filter(item => item.box)" :key="index" class="face-box"
                :class="{ match: face.status === 'candidate' }" :style="faceStyle(face.box!)">
                <span>{{ face.code ?? face.message }}</span>
              </div>
            </template>
            <div v-else class="video-empty">
              <div class="video-reticle"><VideoOff :size="29" :stroke-width="1.4" /></div>
              <strong>{{ !businessReady ? 'HOME 服务或登录状态待确认' : !connection.visible ? '页面隐藏，预览已暂停' : control.streamState.value || '摄像头未启动或画面待刷新' }}</strong>
            </div>
            <div class="video-corners" aria-hidden="true"><i/><i/><i/><i/></div>
            <span class="feed-pill" :class="{ lit: online }"><span class="status-dot"></span>{{ online ? '实时' : '离线' }}</span>
            <span class="video-caption">CAM‑01<span>{{ range }}</span></span>
          </div>
          <div class="feed-result" v-if="online && detections.length">
            <ScanFace :size="16" />
            <span v-for="(face, index) in detections" :key="index">
              {{ face.code ? face.code + ' · ' + face.message : face.message }}
              <b v-if="face.score !== undefined && face.score !== null">{{ formatCandidateScore(face.score) }}</b>
            </span>
          </div>
        </div>
        <div v-if="canPublish" class="feed-controls">
          <label class="device-select"><Radio :size="16" /><select :value="control.device.value" :disabled="!businessReady" aria-label="选择摄像头" @change="selectCamera"
            @focus="control.refreshDevices().catch(() => undefined)">
            <option value="">默认摄像头</option>
            <option v-if="control.device.value && !control.devices.value.some(item => item.deviceId === control.device.value)" :value="control.device.value">当前选择的摄像头（设备列表待刷新）</option>
            <option v-for="(device,index) in control.devices.value.filter(item => item.deviceId)" :key="device.deviceId" :value="device.deviceId">
              {{ device.label || '摄像头 ' + (index + 1) }}
            </option>
          </select></label>
          <button v-if="!control.active.value" class="button primary" type="button" :disabled="!businessReady" @click="control.start"><Play :size="16" />启动摄像头</button>
          <button v-else class="button danger-button" type="button" @click="control.stop"><Square :size="15" />停止采集</button>
        </div>
        <p v-if="canPublish && control.opening.value" class="preview-note" role="status">{{ control.streamState.value }}</p>
        <p class="preview-note">可见页面预览最高 1 FPS；隐藏时暂停预览，采集帧率独立。</p>
        <p v-if="previewError" class="feedback error" role="status">{{ previewError }}；当前画面可能已过期。</p>
        <p v-if="control.message.value" class="feedback error feed-error" role="status">{{ control.message.value }}</p>
      </template>
      <div v-else class="feed-history">
        <form class="history-filter" @submit.prevent="loadHistory">
          <label>开始时间<input v-model="historyStart" type="datetime-local" /></label>
          <label>结束时间<input v-model="historyEnd" type="datetime-local" /></label>
          <button class="button">查询</button>
        </form>
        <p v-if="historyError" class="feedback error">{{ historyError }}</p>
        <div v-else-if="!history.length" class="empty"><History :size="27" /><span>此时间段暂无运行记录</span></div>
        <table v-if="history.length"><thead><tr><th>时间</th><th>状态</th><th>识别模式</th><th>分析帧</th><th>帧率</th><th>掉帧</th><th>P95 延迟</th></tr></thead>
          <tbody><tr v-for="row in history" :key="row.id">
            <td>{{ formatTime(row.created_at) }}</td><td>{{ stateLabels[row.state] ?? '待确认' }}</td>
            <td>{{ modeLabel(row.metrics.mode) }}</td>
            <td>{{ row.metrics.processed ?? '—' }}</td><td>{{ row.metrics.fps == null ? '—' : row.metrics.fps + ' FPS' }}</td>
            <td>{{ row.metrics.dropped == null ? '—' : row.metrics.dropped }}</td><td>{{ row.metrics.p95_ms == null ? '—' : row.metrics.p95_ms + ' ms' }}</td>
          </tr></tbody>
        </table>
      </div>
    </section>
    <div v-if="counts || canEnroll" class="dashboard-rail" :class="{ 'with-live-add': canEnroll }">
      <section v-if="counts" class="card activity">
        <div class="section-head">
          <div class="section-title"><Siren :size="18" /><h2>最近告警</h2></div>
          <button class="text-button" type="button" @click="emit('open-alerts')">全部<ChevronRight :size="15" /></button>
        </div>
        <p v-if="recentStale" class="stale-note" role="status">{{ recentLoaded ? '告警数据已过期，显示上次结果' : recentError ? '告警数据暂不可用' : '正在获取告警数据' }}<span v-if="recentUpdated"> · {{ formatTime(recentUpdated) }}</span></p>
        <p v-if="recentError" class="feedback error">{{ recentError }}</p>
        <div v-if="recentLoaded && !recentStale && !recent.length" class="empty activity-empty"><div class="empty-icon"><CircleAlert :size="23" /></div>
          <strong>暂无候选告警</strong><span>新告警将在此处显示</span></div>
        <div v-if="recent.length" class="activity-list">
          <button v-for="alert in recent" :key="alert.id" type="button" @click="emit('open-alerts')">
            <span class="alarm-icon"><Siren :size="16" /></span>
            <span><b>{{ alert.code }} · {{ alert.label }}</b><small>{{ formatTime(alert.created_at, true) }}</small></span>
            <span class="score">{{ formatCandidateScore(alert.score) }}</span>
          </button>
        </div>
      </section>
      <section class="card session-card">
        <div class="section-head"><div class="section-title"><Clock4 :size="18" /><h2>采集会话</h2></div></div>
        <dl><div><dt>信号源</dt><dd>笔记本摄像头</dd></div>
          <div><dt>连接状态</dt><dd><span class="status-dot" :class="{ green: online }"></span>{{ props.liveFresh ? stateLabels[camera?.state ?? 'unknown'] ?? stateLabels.unknown : '待确认 / 已过期' }}</dd></div>
          <div><dt>已分析帧</dt><dd>{{ props.liveFresh ? session?.processed ?? '—' : '—' }} 帧</dd></div></dl>
      </section>
      <section v-if="canEnroll" class="card live-add-card">
        <div class="section-head"><div class="section-title"><ImagePlus :size="18" /><h2>实时添加</h2></div></div>
        <div class="live-add-body">
          <p>将当前摄像头画面保存为参考图片，也可以同时新建档案。</p>
          <p v-if="enrollMessage" class="positive" role="status">{{ enrollMessage }}</p>
          <p v-if="enrollError && !enrollOpen" class="negative" role="alert">{{ enrollError }}</p>
          <button class="button primary" type="button" :disabled="!online" @click="openLiveAdd">
            <Aperture :size="16" />采集并添加
          </button>
          <small v-if="!online" class="dim">摄像头在线后可添加实时画面。</small>
        </div>
      </section>
    </div>
  </div>
  <div v-if="enrollOpen" class="modal-overlay" @click.self="enrollBusy || (enrollOpen = false)">
    <section class="card modal live-add-modal" role="dialog" aria-modal="true" aria-labelledby="live-add-title">
      <div class="section-head">
        <div class="section-title"><ImagePlus :size="18" /><h2 id="live-add-title">实时添加到识别档案</h2></div>
        <button class="icon-button" type="button" title="关闭" :disabled="enrollBusy" @click="enrollOpen = false"><X :size="18" /></button>
      </div>
      <form class="modal-body" @submit.prevent="saveLiveAdd">
        <div class="segmented" role="group" aria-label="添加目标">
          <button type="button" :class="{ selected: enrollMode === 'existing' }" :disabled="enrollBusy"
            @click="enrollMode = 'existing'">添加图片到已有档案</button>
          <button type="button" :class="{ selected: enrollMode === 'new' }" :disabled="enrollBusy"
            @click="enrollMode = 'new'">新建档案并采集</button>
        </div>
        <label v-if="enrollMode === 'existing'">目标档案
          <select v-model="selectedRecord" :disabled="enrollBusy || !enrollRecords.length" required>
            <option value="" disabled>请选择档案</option>
            <option v-for="row in enrollRecords" :key="row.id" :value="row.id">{{ row.label }} · {{ row.code }}（{{ modeLabels[row.mode] }}）</option>
          </select>
        </label>
        <template v-else>
          <SubjectFields v-model="newRecord" :creating="true" :show-enabled="false" :dictionaries="dictionaries.data.value" :dictionaries-ready="dictionaries.ready.value" :dictionary-error="dictionaries.error.value" :loading="dictionaries.loading.value" :disabled="enrollBusy" @retry="dictionaries.load(true)" />
        </template>
        <p class="feedback">点击确认时会采集一张当前画面，并作为参考图片保存。</p>
        <p v-if="enrollError" class="feedback error" role="alert">{{ enrollError }}</p>
        <div class="actions">
          <button class="button" type="button" :disabled="enrollBusy" @click="enrollOpen = false">取消</button>
          <button class="button primary" type="submit" :disabled="enrollBusy || !online || (enrollMode === 'existing' && !enrollRecords.length) || (enrollMode === 'new' && newRecord.mode === 'face' && !dictionaries.ready.value)">
            <Plus :size="16" />{{ enrollBusy ? '正在保存…' : '采集并添加' }}
          </button>
        </div>
      </form>
    </section>
  </div>
</template>
