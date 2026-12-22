<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Aperture, ArrowUp, Bot, Check, CornerDownLeft, FileImage, History, Paperclip, Plus, Settings2, X } from 'lucide-vue-next'
import { alertLabels, api as baseApi, businessReady, connection as service, ensureAvailable, errorText, formatCandidateScore, formatTime, json, RequestScope } from './api'
import type { ApiOptions } from './api'
import type { Face, RecognitionMode } from './api'

interface ToolResult {
  tool: string; error?: string; dataset?: string; faces?: Face[]; objects?: Face[];
  records?: { code: string; label: string; enabled?: boolean; state?: string; score?: number | null }[]
}
interface Chat { id: string; question: string; answer: string; results: ToolResult[]; created_at: number }
interface Attachment { id: string; source: string; name: string }
interface AgentConnection {
  configured: boolean; source: 'account' | 'environment' | null; provider: 'api' | 'ccswitch' | 'dsh';
  label: string; base_url: string; model: string; api_key_set: boolean; reasoning_encrypted: boolean
}
const props = defineProps<{ canAttach: boolean; canCapture: boolean; cameraState?: string; preferredMode?: RecognitionMode }>()
const scope = new RequestScope()
const api = <T,>(path: string, init: ApiOptions = {}) => baseApi<T>(path, { ...init, signal: scope.signal })
const historyLoaded = ref(false)
const historyStale = ref(true)
const configStale = ref(true)
const lastUpdated = ref(0)
let loading: Promise<void> | undefined
const recognitionMode = ref<RecognitionMode>(props.preferredMode ?? 'face')
const histories = ref<Chat[]>([])
const thread = ref<Chat[]>([])
const question = ref('')
const error = ref('')
const busy = ref(false)
const attaching = ref(false)
let composing = false
let imeEnterHeld = false
const attachment = ref<Attachment | null>(null)
const pending = ref('')
const scrollArea = ref<HTMLElement | null>(null)
const connection = ref<AgentConnection | null>(null)
const connectionOpen = ref(false)
const connectionBusy = ref(false)
const connectionError = ref('')
const connectionMessage = ref('')
const connectionForm = reactive({
  provider: 'api' as 'api' | 'ccswitch' | 'dsh', label: 'OpenAI 兼容服务',
  base_url: 'https://api.openai.com/v1', model: '', api_key: '', reasoning_encrypted: false,
})

async function load() {
  try {
    const rows = await api<Chat[]>('/api/chat')
    if (scope.signal.aborted) return
    histories.value = rows; historyLoaded.value = true; historyStale.value = false; lastUpdated.value = Date.now() / 1000; error.value = ''
  } catch (err) { historyStale.value = true; if (!scope.signal.aborted && businessReady.value) error.value = errorText(err) }
}
async function loadConnection() {
  try {
    const value = await api<AgentConnection>('/api/agent/connection')
    if (scope.signal.aborted) return
    connection.value = value; configStale.value = false; connectionError.value = ''
  } catch (err) { configStale.value = true; if (!scope.signal.aborted && businessReady.value) connectionError.value = errorText(err) }
}
function reload(): Promise<void> {
  if (loading) return loading
  if (!businessReady.value || !service.visible || service.revalidating) return Promise.resolve()
  loading = Promise.all([load(), loadConnection()]).then(() => undefined).finally(() => { loading = undefined })
  return loading
}
onMounted(() => { void reload() })
watch(() => service.refreshVersion, () => { void reload() })
watch(businessReady, ready => {
  if (!ready) { historyStale.value = true; configStale.value = true; connectionForm.api_key = ''; connectionOpen.value = false }
})
onBeforeUnmount(() => { scope.cancel(); connectionForm.api_key = '' })

function openConnection() {
  if (!ensureAvailable() || connectionBusy.value) return
  connectionError.value = ''
  connectionMessage.value = ''
  Object.assign(connectionForm, {
    provider: connection.value?.provider ?? 'api',
    label: connection.value?.source === 'environment' ? 'OpenAI 兼容服务' : connection.value?.label ?? 'OpenAI 兼容服务',
    base_url: connection.value?.base_url ?? 'https://api.openai.com/v1',
    model: connection.value?.model ?? '', api_key: '',
    reasoning_encrypted: connection.value?.reasoning_encrypted ?? false,
  })
  connectionOpen.value = true
}

function connectionPayload() {
  return {
    ...connectionForm,
    label: connectionForm.label.trim(), base_url: connectionForm.base_url.trim(),
    model: connectionForm.model.trim(), api_key: connectionForm.api_key.trim() || null,
  }
}

async function saveConnection() {
  if (!ensureAvailable() || connectionBusy.value) return
  connectionBusy.value = true
  connectionError.value = ''
  connectionMessage.value = ''
  try {
    connection.value = await api<AgentConnection>('/api/agent/connection', json('PUT', connectionPayload()))
    connectionForm.api_key = ''
    connectionOpen.value = false
    connectionMessage.value = '模型连接已保存。'
  } catch (err) { connectionError.value = errorText(err) }
  finally { connectionBusy.value = false }
}

async function testConnection() {
  if (!ensureAvailable() || connectionBusy.value) return
  connectionBusy.value = true
  connectionError.value = ''
  connectionMessage.value = ''
  try {
    const result = await api<{ ok: boolean; model: string }>(
      '/api/agent/connection/test', json('POST', connectionPayload()),
    )
    connectionMessage.value = '连接成功：' + result.model
  } catch (err) { connectionError.value = errorText(err) }
  finally { connectionBusy.value = false }
}

async function clearConnection() {
  if (!ensureAvailable() || connectionBusy.value) return
  if (!window.confirm('删除当前账号保存的模型连接？之后将使用服务器环境变量配置。')) return
  connectionBusy.value = true
  connectionError.value = ''
  try {
    await api('/api/agent/connection', { method: 'DELETE' })
    connection.value = await api<AgentConnection>('/api/agent/connection')
    connectionOpen.value = false
    connectionMessage.value = '已删除账号连接配置。'
  } catch (err) { connectionError.value = errorText(err) }
  finally { connectionBusy.value = false }
}

function scroll() {
  void nextTick(() => { if (scrollArea.value) scrollArea.value.scrollTop = scrollArea.value.scrollHeight })
}
async function choose(file: File | null) {
  if (!ensureAvailable() || attaching.value || busy.value) return
  attaching.value = true
  error.value = ''
  try {
    const body = new FormData()
    if (file) body.append('file', file)
    const data = await api<{ id: string; source: string }>(
      '/api/attachments' + (file ? '' : '/snapshot'), { method: 'POST', ...(file ? { body } : {}) })
    attachment.value = { ...data, name: file?.name ?? '当前摄像头抓拍' }
    if (!question.value.trim()) question.value = '请识别这张图片并列出结果。'
  } catch (err) { error.value = errorText(err) }
  finally { attaching.value = false }
}
function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void choose(file)
}
function show(row: Chat) {
  if (busy.value) return
  thread.value = [row]
  attachment.value = null
  question.value = ''
  error.value = ''
  scroll()
}
function startNew() {
  thread.value = []
  question.value = ''
  attachment.value = null
  error.value = ''
}
function startComposerComposition() {
  composing = true
  imeEnterHeld = false
}
function endComposerComposition() { composing = false }
function resetComposerComposition() { composing = false; imeEnterHeld = false }
function composerKeyup(event: KeyboardEvent) {
  if (event.key === 'Enter') imeEnterHeld = false
}
function composerKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.defaultPrevented) return
  if (composing || event.isComposing || event.keyCode === 229) {
    // Candidate confirmation owns this physical Enter until keyup, including
    // a second keydown delivered after compositionend with cleared IME flags.
    imeEnterHeld = true
    return
  }
  if (imeEnterHeld || event.shiftKey || event.altKey || event.metaKey) return
  event.preventDefault()
  if (!event.repeat) void send()
}
async function send() {
  const text = question.value.trim()
  if (!text || busy.value || attaching.value || !ensureAvailable()) return
  busy.value = true
  pending.value = text
  error.value = ''
  scroll()
  try {
    const answer = await api<Chat>('/api/chat', json('POST', {
      question: text, image_ref: attachment.value?.id ?? null,
      mode: recognitionMode.value,
      previous_chat_id: thread.value.at(-1)?.id ?? null,
    }))
    thread.value = [...thread.value, answer]
    histories.value = [answer, ...histories.value].slice(0, 25)
    question.value = ''
    attachment.value = null
  } catch (err) { error.value = errorText(err) }
  finally { pending.value = ''; busy.value = false; scroll() }
}
</script>

<template>
  <div class="page-head"><div><h1>分析智能体</h1><p>查询档案和告警，或对上传图片和摄像头抓拍发起识别。</p>
      <small class="connection-status" :class="{ ready: connection?.configured }">
        {{ configStale ? '连接配置待确认 / 已过期' : connection?.configured ? connection.label + ' · ' + connection.model : '模型服务尚未配置' }}
      </small>
    </div>
    <div class="assistant-head-actions">
      <button class="button" type="button" :disabled="busy || attaching" @click="openConnection"><Settings2 :size="16" />模型连接</button>
      <button class="button" type="button" :disabled="busy || attaching" @click="startNew"><Plus :size="16" />新查询</button>
    </div>
  </div>
  <p v-if="connectionMessage" class="feedback" role="status">{{ connectionMessage }}</p>
  <div class="assistant-layout">
    <section class="card conversation">
      <div class="section-head"><div class="section-title"><Bot :size="19" /><h2>分析对话</h2></div></div>
      <div ref="scrollArea" class="transcript" aria-live="polite">
        <div v-if="!thread.length && !pending" class="assistant-welcome">
          <div class="assistant-icon"><Bot :size="28" /></div>
          <h2>查询档案和告警</h2>
          <p>输入演示编号、告警状态或在本轮附加一张图片。</p>
          <button class="button" type="button" @click="question = '有哪些待复核的告警？'">有哪些待复核的告警？<CornerDownLeft :size="14" /></button>
        </div>
        <div v-for="chat in thread" :key="chat.id" class="turn">
          <div class="question-bubble">{{ chat.question }}</div>
          <div class="answer"><span class="small-bot"><Bot :size="16" /></span><div>
            <p>{{ chat.answer }}</p>
            <div v-for="(result, index) in chat.results" :key="index" class="tool-result">
              <strong>{{ result.tool === 'identify_face' ? '人脸识别结果' : result.tool === 'identify_object' ? '物体识别结果' : '记录查询结果' }}</strong>
              <p v-if="result.error" class="negative">{{ result.error }}</p>
              <p v-for="(face, faceIndex) in result.faces ?? result.objects" :key="faceIndex">
                {{ face.code ? face.code + ' · ' + face.label + ' · ' : '' }}{{ face.message }}
                <b v-if="face.score !== undefined && face.score !== null">{{ formatCandidateScore(face.score) }}</b>
              </p>
              <template v-if="result.records">
                <p v-if="!result.records.length">未检索到符合条件的记录</p>
                <p v-for="(record, pos) in result.records" :key="pos">{{ record.code }} · {{ record.label }}
                  <span v-if="record.state"> · {{ alertLabels[record.state] }}</span>
                  <b v-if="record.score !== undefined && record.score !== null">{{ formatCandidateScore(record.score) }}</b></p>
              </template>
            </div>
          </div></div>
        </div>
        <div v-if="pending" class="turn"><div class="question-bubble">{{ pending }}</div>
          <div class="answer"><span class="small-bot"><Bot :size="16" /></span><span class="dim">正在分析…</span></div>
        </div>
      </div>
      <form class="composer" @submit.prevent="send">
        <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
        <div v-if="attachment" class="attachment"><FileImage :size="15" /><span>{{ attachment.name }}</span>
          <button class="icon-button" type="button" title="移除图片" :disabled="busy" @click="attachment = null"><X :size="15" /></button></div>
        <textarea v-model="question" aria-label="输入问题" placeholder="输入你的问题…" rows="2" maxlength="2000" :disabled="busy"
          @keydown="composerKeydown" @keyup="composerKeyup" @compositionstart="startComposerComposition"
          @compositionend="endComposerComposition" @blur="resetComposerComposition" />
        <div class="composer-actions">
          <label v-if="props.canAttach" class="button upload-button" :class="{ disabled: busy || attaching }"><Paperclip :size="16" />上传图片
            <input type="file" accept="image/jpeg,image/png" :disabled="busy || attaching" @change="upload" />
          </label>
          <button v-if="props.canAttach && props.canCapture" class="button" type="button" :disabled="busy || attaching || cameraState !== 'online'"
            @click="choose(null)"><Aperture :size="16" />使用当前抓拍</button>
          <select v-if="props.canAttach" v-model="recognitionMode" class="composer-mode" aria-label="图片识别模式" :disabled="busy">
            <option value="face">人脸识别</option><option value="object">物体识别</option>
          </select>
          <button class="button primary send" :disabled="busy || attaching || !question.trim()"><ArrowUp :size="17" />发送</button>
        </div>
      </form>
    </section>
    <aside class="card chat-history">
      <div class="section-head"><div class="section-title"><History :size="17" /><h2>查询历史</h2></div></div>
      <p v-if="historyStale" class="stale-note" role="status">{{ historyLoaded ? "历史数据已过期，保留上次结果" : "历史数据尚未加载或暂不可用" }}<span v-if="lastUpdated"> · {{ formatTime(lastUpdated) }}</span></p>
      <div v-if="historyLoaded && !historyStale && !histories.length" class="empty"><History :size="24" /><span>暂无查询记录</span></div>
      <button v-for="row in histories" :key="row.id" type="button" :disabled="busy || attaching" @click="show(row)">
        <strong>{{ row.question }}</strong><small>{{ formatTime(row.created_at) }}</small></button>
    </aside>
  </div>
  <div v-if="connectionOpen" class="modal-overlay" @click.self="!connectionBusy && (connectionOpen = false)">
    <section class="card modal connection-modal" role="dialog" aria-modal="true" aria-labelledby="connection-title">
      <div class="section-head">
        <div class="section-title"><Settings2 :size="18" /><h2 id="connection-title">模型连接</h2></div>
        <button class="icon-button" type="button" title="关闭" :disabled="connectionBusy" @click="connectionOpen = false"><X :size="18" /></button>
      </div>
      <form class="modal-body" @submit.prevent="saveConnection">
        <label>接入方式<select v-model="connectionForm.provider" :disabled="connectionBusy">
          <option value="api">OpenAI 兼容 API</option><option value="ccswitch">CC Switch</option>
          <option value="dsh">真实 DSH 运行时（星驰 API）</option>
        </select></label>
        <label>连接名称<input v-model.trim="connectionForm.label" required maxlength="60" :disabled="connectionBusy" /></label>
        <label>服务基础地址<input v-model.trim="connectionForm.base_url" type="url" required maxlength="2048"
          placeholder="https://api.openai.com/v1" :disabled="connectionBusy" /></label>
        <label>模型名称<input v-model.trim="connectionForm.model" required maxlength="120" placeholder="例如 gpt-4.1" :disabled="connectionBusy" /></label>
        <label>API 密钥<input v-model="connectionForm.api_key" type="password" autocomplete="new-password"
          :placeholder="connection?.api_key_set ? '留空以保留当前密钥' : '输入 API 密钥'" :disabled="connectionBusy" /></label>
        <p class="connection-help">使用支持 OpenAI Responses API 的服务。地址填写 /responses 之前的基础路径，CC Switch 地址需能从应用服务器访问。</p>
        <p v-if="connectionForm.provider === 'dsh'" class="connection-help">通过服务器上的真实 DSH 客户端接入星驰 API；每次问题独立执行，最多 4 次模型回复，仅保留上一轮问答，防止会话轮数持续累积。需安装 Node 24 与 DSH 运行依赖。</p>
        <label class="check"><input v-model="connectionForm.reasoning_encrypted" type="checkbox" :disabled="connectionBusy" />服务需要加密推理内容</label>
        <p v-if="connectionError" class="feedback error" role="alert">{{ connectionError }}</p>
        <p v-if="connectionMessage" class="feedback" role="status">{{ connectionMessage }}</p>
        <div class="actions connection-actions">
          <button v-if="connection?.source === 'account'" class="button danger-button connection-remove" type="button"
            :disabled="connectionBusy" @click="clearConnection">删除连接</button>
          <button class="button" type="button" :disabled="connectionBusy" @click="testConnection"><Check :size="15" />{{ connectionBusy ? '请稍候…' : '测试连接' }}</button>
          <button class="button primary" type="submit" :disabled="connectionBusy"><Check :size="15" />保存连接</button>
        </div>
      </form>
    </section>
  </div>
</template>
