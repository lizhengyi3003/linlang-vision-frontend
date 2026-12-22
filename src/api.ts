import { computed, nextTick, reactive } from 'vue'

export type ErrorKind = 'unauthorized' | 'forbidden' | 'edge' | 'http' | 'network' | 'timeout' | 'cancelled' | 'protocol' | 'unavailable'
export class ApiError extends Error {
  constructor(public status: number, message: string, public code = '', public kind: ErrorKind = 'http', public resultUnknown = false) { super(message) }
}
type ModelState = 'ready' | 'loading' | 'error' | 'unknown'
export interface ServiceStatus {
  site: 'online'; home: 'reachable' | 'unreachable' | 'unknown'; api: 'ready' | 'unavailable' | 'unknown';
  models: { face: ModelState; object: ModelState }; camera: 'online' | 'offline' | 'unknown';
  checked_at: number | null; age_ms: number | null; stale: boolean
}
const unknownStatus = (): ServiceStatus => ({ site: 'online', home: 'unknown', api: 'unknown', models: { face: 'unknown', object: 'unknown' }, camera: 'unknown', checked_at: null, age_ms: null, stale: true })
const initialVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
let locallyLocked = false
try { locallyLocked = sessionStorage.getItem('linlang-local-lock') === '1' } catch { /* storage may be disabled */ }
export const connection = reactive({
  managed: false, phase: 'checking' as 'checking' | 'ready' | 'offline' | 'unknown',
  auth: 'unknown' as 'unknown' | 'authenticated' | 'anonymous' | 'forbidden',
  status: unknownStatus(), visible: initialVisible(), generation: 0, refreshVersion: 0,
  probeVersion: 0, probing: false, locked: locallyLocked, notice: '', lastEventAt: 0,
  revalidating: false,
})
export const businessReady = computed(() => connection.phase === 'ready' && connection.auth === 'authenticated' && !connection.locked)
export const serviceMessage = computed(() => connection.phase === 'offline' ? 'HOME 服务暂不可达，登录、档案、告警和智能体暂不可用。'
  : connection.phase === 'ready' ? '业务服务可达' : '服务状态尚未确认；这不代表 HOME 已关机。')
const requests = new Set<AbortController>()
const unauthorizedListeners = new Set<() => void>()
export function onUnauthorized(listener: () => void) { unauthorizedListeners.add(listener); return () => { unauthorizedListeners.delete(listener) } }
export function invalidateRequests() {
  connection.generation += 1
  for (const controller of requests) controller.abort()
  requests.clear()
}
export function setAuthentication(value: typeof connection.auth) {
  if (value !== 'authenticated' && connection.auth === 'authenticated') invalidateRequests()
  connection.auth = value
}
export function setLocalLock(value: boolean) {
  connection.locked = value
  try { value ? sessionStorage.setItem('linlang-local-lock', '1') : sessionStorage.removeItem('linlang-local-lock') } catch { /* never persist user data */ }
}
export function ensureAvailable(): boolean {
  if (businessReady.value && !connection.revalidating) return true
  connection.notice = connection.locked ? '本机已锁定，请重新登录。' : connection.revalidating ? '正在核验会话权限，请稍候。' : serviceMessage.value
  void probeStatus()
  return false
}
export interface ApiOptions extends RequestInit { timeoutMs?: number; bypassGate?: boolean }
export function requestTimeout(path: string, init: ApiOptions = {}) {
  if (init.timeoutMs !== undefined) return init.timeoutMs
  if (path === '/_service/status') return 8000
  if ((path === '/api/chat' || path === '/api/agent/connection/test') && (init.method ?? 'GET').toUpperCase() !== 'GET') return 115000
  if (typeof FormData !== 'undefined' && init.body instanceof FormData) return 120000
  return 15000
}
const edgeCodes = new Set(['HOME_UNAVAILABLE', 'GATEWAY_TIMEOUT', 'ORIGIN_AUTH_ERROR'])
async function request<T>(path: string, init: ApiOptions, blob: boolean): Promise<T> {
  const { timeoutMs: _timeout, bypassGate = false, signal, ...options } = init
  const business = path.startsWith('/api/') && !bypassGate
  const writing = !['GET', 'HEAD', 'OPTIONS'].includes((init.method ?? 'GET').toUpperCase())
  if (connection.managed && business && (!businessReady.value || connection.revalidating)) {
    throw new ApiError(0, connection.revalidating ? '正在核验会话权限，请稍候' : serviceMessage.value, 'SERVICE_UNCONFIRMED', 'unavailable')
  }
  const generation = connection.generation
  const controller = new AbortController()
  let timedOut = false
  const abort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', abort, { once: true })
  if (business) requests.add(controller)
  let rejectAbort: (() => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = () => reject(new DOMException('Request cancelled', 'AbortError'))
    controller.signal.addEventListener('abort', rejectAbort, { once: true })
  })
  const read = <V,>(promise: Promise<V>) => Promise.race([promise, aborted])
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, requestTimeout(path, init))
  const current = () => !controller.signal.aborted && (!business || generation === connection.generation)
  try {
    if (controller.signal.aborted) throw new DOMException('Request cancelled', 'AbortError')
    const response = await read(fetch(path, { credentials: 'same-origin', cache: 'no-store', ...options, signal: controller.signal }))
    if (!current()) throw new DOMException('Request cancelled', 'AbortError')
    if (response.status === 204 && response.ok) return undefined as T
    if (response.ok && blob) {
      if (!/^image\/(jpeg|png|webp)(;|$)/i.test(response.headers.get('content-type') ?? '')) throw new ApiError(response.status, '画面响应格式无效，请重新检测服务', 'INVALID_CONTENT_TYPE', 'protocol')
      const value = await read(response.blob())
      if (!current()) throw new DOMException('Request cancelled', 'AbortError')
      return value as T
    }
    const isJson = /\bapplication\/(?:[\w.-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')
    const data = isJson ? await read(response.json().catch(() => null)) : null
    if (!current()) throw new DOMException('Request cancelled', 'AbortError')
    if (response.ok) {
      if (data === null) throw new ApiError(response.status, '服务返回了非 JSON 或无效响应，请重新检测', 'INVALID_RESPONSE', 'protocol')
      const listPath = path.split('?')[0]
      if ((init.method ?? 'GET').toUpperCase() === 'GET' && ['/api/subjects', '/api/alerts', '/api/chat', '/api/accounts', '/api/audit'].includes(listPath) && !Array.isArray(data)) {
        throw new ApiError(response.status, '列表响应格式无效，已保留上次数据', 'INVALID_RESPONSE', 'protocol')
      }
      return data as T
    }
    const code = typeof data?.code === 'string' ? data.code : ''
    const kind: ErrorKind = response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : edgeCodes.has(code) ? 'edge' : 'http'
    const message = typeof data?.detail === 'string' ? data.detail.slice(0, 1000)
      : response.status === 401 ? '登录已失效，请重新登录'
      : response.status === 403 ? '请求被拒绝，请检查权限或入口访问策略'
      : response.status === 422 ? '请检查输入格式和长度' : `服务请求失败（HTTP ${response.status}），请重试或重新检测`
    if (business && response.status === 401) {
      setAuthentication('anonymous')
      for (const listener of unauthorizedListeners) listener()
    }
    if (kind === 'edge' || (!isJson && response.status >= 400)) void probeStatus()
    throw new ApiError(response.status, message, code, kind, writing && response.status >= 500)
  } catch (error) {
    if (error instanceof ApiError) { if (error.kind === 'protocol' && path !== '/_service/status') void probeStatus(); throw error }
    if (controller.signal.aborted || (business && generation !== connection.generation)) {
      throw new ApiError(0, timedOut ? '请求超时，已停止等待' : '请求已取消', timedOut ? 'REQUEST_TIMEOUT' : 'REQUEST_ABORTED', timedOut ? 'timeout' : 'cancelled', writing)
    }
    if (path !== '/_service/status') void probeStatus()
    throw new ApiError(0, '网络连接失败，请检查网络或重新检测服务', 'NETWORK_ERROR', 'network', writing)
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort)
    if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort)
    requests.delete(controller)
  }
}
const pageReads = new Set<Promise<unknown>>()
export function api<T>(path: string, init: ApiOptions = {}) {
  const result = request<T>(path, init, false)
  if (path.startsWith('/api/') && !init.bypassGate && (init.method ?? 'GET').toUpperCase() === 'GET') {
    pageReads.add(result)
    void result.finally(() => pageReads.delete(result)).catch(() => undefined)
  }
  return result
}
export async function settlePageReads() {
  // Page mounts/watchers can chain a list GET followed by a detail GET.
  for (let round = 0; round < 4; round += 1) {
    await nextTick()
    if (!pageReads.size) return
    await Promise.allSettled([...pageReads])
  }
}
export function apiBlob(path: string, init: ApiOptions = {}) { return request<Blob>(path, init, true) }

export function uploadBatches<T extends { size: number }>(files: T[], limit: number): T[][] {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('服务器上传批次设置无效，请刷新档案后重试')
  const groups: T[][] = []
  let group: T[] = [], bytes = 0
  for (const file of files) {
    if (file.size > 10 * 1024 * 1024) throw new Error('单张图片不能超过 10 MiB；尚未开始上传')
    // Reserve one MiB for multipart headers/filenames; HOME enforces actual bytes.
    if (group.length >= limit || bytes + file.size > 63 * 1024 * 1024) { groups.push(group); group = []; bytes = 0 }
    group.push(file); bytes += file.size
  }
  if (group.length) groups.push(group)
  return groups
}

export function parseServiceStatus(value: unknown): ServiceStatus {
  const v = value as ServiceStatus | null
  if (!v || v.site !== 'online' || !['reachable', 'unreachable', 'unknown'].includes(v.home)
      || !['ready', 'unavailable', 'unknown'].includes(v.api) || !['online', 'offline', 'unknown'].includes(v.camera)
      || !v.models || ![v.models.face, v.models.object].every(x => ['ready', 'loading', 'error', 'unknown'].includes(x))
      || typeof v.stale !== 'boolean' || !(v.checked_at === null || (typeof v.checked_at === 'number' && Number.isFinite(v.checked_at)))
      || !(v.age_ms === null || (typeof v.age_ms === 'number' && Number.isFinite(v.age_ms) && v.age_ms >= 0))) throw new ApiError(0, '服务状态响应格式无效', 'INVALID_STATUS', 'protocol')
  return v
}
let probe: Promise<void> | null = null
let lastProbe = -Infinity
let monitorCount = 0
let timer: ReturnType<typeof setTimeout> | undefined
let failures = 0
export const statusDelay = (failureCount: number, visible = true) => visible ? Math.min(60000, 10000 * 2 ** Math.min(failureCount, 3)) : 60000
function scheduleStatus() {
  clearTimeout(timer)
  if (monitorCount) timer = setTimeout(() => { void probeStatus() }, statusDelay(failures, connection.visible))
}
function visibilityChanged() {
  const visible = initialVisible()
  if (visible && !connection.visible) connection.revalidating = true
  connection.visible = visible
  if (visible) void probeStatus(); else scheduleStatus()
}
function browserOnline() { void probeStatus() }
function applyStatus(status: ServiceStatus) {
  connection.status = status
  const phase = status.stale ? 'unknown' : status.home === 'unreachable' || status.api === 'unavailable' ? 'offline'
    : status.home === 'reachable' && status.api === 'ready' ? 'ready' : 'unknown'
  if (phase !== 'ready') {
    if (connection.phase === 'ready') invalidateRequests()
    if (connection.auth === 'authenticated') setAuthentication('unknown')
  }
  connection.phase = phase
}
export function probeStatus(): Promise<void> {
  if (probe) return probe
  if (Date.now() - lastProbe < 1500) { scheduleStatus(); return Promise.resolve() }
  lastProbe = Date.now(); connection.probing = true
  probe = (async () => {
    try {
      applyStatus(parseServiceStatus(await api<unknown>('/_service/status', { bypassGate: true })))
      failures = connection.phase === 'ready' ? 0 : Math.min(failures + 1, 3)
    } catch {
      applyStatus(unknownStatus()); failures = Math.min(failures + 1, 3)
    } finally {
      connection.probeVersion += 1; connection.probing = false; probe = null; scheduleStatus()
    }
  })()
  return probe
}
export function startStatusMonitoring() {
  connection.managed = true
  monitorCount += 1
  if (monitorCount === 1) { document.addEventListener('visibilitychange', visibilityChanged); window.addEventListener('online', browserOnline); void probeStatus() }
  return () => {
    monitorCount = Math.max(0, monitorCount - 1)
    if (!monitorCount) { clearTimeout(timer); document.removeEventListener('visibilitychange', visibilityChanged); window.removeEventListener('online', browserOnline); invalidateRequests() }
  }
}

/** A page owns its lifetime; a changed auth/service generation owns all pages. */
export class RequestScope {
  private controller = new AbortController()
  get signal() { return this.controller.signal }
  cancel() { this.controller.abort() }
}

export function json(method: string, body: object): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export function formatTime(value: number, short = false) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', hour12: false, month: short ? undefined : '2-digit',
    day: short ? undefined : '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(value * 1000)
}

export function errorText(error: unknown) {
  if (error instanceof ApiError) return error.resultUnknown ? error.message + '。操作结果尚未确认；恢复后请先查询，勿直接重复提交。' : error.kind === 'cancelled' ? '' : error.message
  return error instanceof Error ? error.message : '发生错误，请重试'
}

export function localDate(value: string) {
  return value ? String(Date.parse(value + ':00+08:00') / 1000) : ''
}

export const alertLabels: Record<string, string> = {
  pending: '待复核', confirmed: '已确认', dismissed: '已排除',
}
export const stateLabels: Record<string, string> = {
  online: '在线', offline: '离线', connecting: '连接中', connected: '已接入',
  ready: '已就绪', loading: '加载中', error: '异常', mode_changed: '已切换模式',
  awaiting_frame: '等待画面', unknown: '待确认', unavailable: '不可用', reachable: '可达', unreachable: '不可达',
}

export type RecognitionMode = 'face' | 'object'
export const modeLabels: Record<string, string> = { face: '人脸识别', object: '物体识别', unknown: '未知识别模式' }
export function modeLabel(mode: unknown): string {
  return typeof mode === 'string' ? modeLabels[mode] ?? '未知识别模式' : '未知识别模式'
}
export function formatCandidateScore(score: unknown): string {
  return typeof score === 'number' && Number.isFinite(score) ? score.toFixed(3) : '—'
}

export type PersonnelKind = 'person_type' | 'department' | 'position' | 'tag'
export interface PersonnelTerm { id: string; kind: PersonnelKind; name: string; parent_id: string | null; enabled: boolean; selectable: boolean }
export type PersonnelDictionaries = Record<PersonnelKind, PersonnelTerm[]>
export interface PersonnelInput { external_code: string | null; person_type_id: string | null; department_id: string | null; position_id: string | null; tag_ids: string[] }
export interface PersonnelProfile extends PersonnelInput { person_type: PersonnelTerm | null; department: PersonnelTerm | null; position: PersonnelTerm | null; tags: PersonnelTerm[] }
export interface SubjectRecord { id: string; code: string; label: string; notes: string; enabled: boolean; mode: RecognitionMode; active_revision: number | null; updated_at: number; personnel?: PersonnelProfile | null }

export interface User { id: string; username: string; role: string; role_id: string; permissions: string[] }
export interface Face { status: string; message: string; box?: number[]; code?: string; label?: string; score?: number | null; detector_label?: string }
export interface Camera {
  id: string; state: string; vision: string; frame_version: number; faces: Face[]; detections: Face[];
  mode: RecognitionMode; models: Record<RecognitionMode, string>;
  size: number[]; received: number; processed: number; dropped: number;
  fps: number; latency_ms: number | null; p95_ms: number | null; duration_s: number;
  last_session: Camera | null
}
export interface Counts { pending: number; confirmed: number; dismissed: number }
export interface Alert {
  id: string; code: string; label: string; score?: number | null; camera_id: string; revision: number; mode: RecognitionMode | 'unknown' | (string & {});
  state: string; review_note: string; reviewed_at: number | null; created_at: number
  identity_match?: boolean
}
