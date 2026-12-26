<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  Activity, ArrowRight, Bot, CircleAlert, ClipboardList, Clock3, ContactRound, LayoutDashboard,
  LogOut, PanelLeftClose, PanelLeftOpen, ScanFace, ShieldCheck, Siren, UserRound,
} from 'lucide-vue-next'
import { api, ApiError, businessReady, connection, errorText, formatTime, invalidateRequests, json,
  onUnauthorized, probeStatus, serviceMessage, setAuthentication, setLocalLock, settlePageReads, startStatusMonitoring } from './api'
import { stateLabels } from './api'
import type { Camera, Counts, User } from './api'
import { useCamera } from './camera'
import Dashboard from './Dashboard.vue'
import Records from './Records.vue'
import Alerts from './Alerts.vue'
import Assistant from './Assistant.vue'
import Administration from './Administration.vue'
import Home from './Home.vue'
import FeatureUnavailable from './FeatureUnavailable.vue'
import SystemFooter from './SystemFooter.vue'
import ScreeningProgress from './ScreeningProgress.vue'
import ScreeningResults from './ScreeningResults.vue'
import ScreeningHistory from './ScreeningHistory.vue'
import TaskDetail from './TaskDetail.vue'
import { createScreeningRouteState, screeningNavigationTarget } from './screeningRouteState'
import type { ScreeningRouteIntent } from './screeningRouteState'
import packageInfo from '../package.json'
import { parseHomeHash, resolveHomeRoute } from './homeRoutes'
import type { HomeCountsSummary, HomeEntry } from './homeTypes'
import { cancelHomeNavigation, completeHomeNavigationStop, confirmHomeNavigation, createHomeNavigation,
  failHomeHistory, invalidateHomeNavigation, requestHomeNavigation } from './homeNavigation'
import type { NavigationContext, NavigationLocation, NavigationTransition } from './homeNavigation'

const user = ref<User | null>(null)
const initializing = ref(true)
const loginError = ref('')
const username = ref('')
const password = ref('')
const signingIn = ref(false)
const initialHash = location.hash || (location.pathname === '/admin' || location.pathname?.startsWith('/admin/') ? '#administration'
  : location.pathname === '/big-screen' ? '#big-screen' : '#home')
const initialRoute = parseHomeHash(initialHash)
const navState = shallowRef(createHomeNavigation(initialRoute.ok ? initialRoute.hash : location.hash))
const collapsed = ref(false)
const clock = ref(Date.now() / 1000)
const camera = ref<Camera | null>(null)
const counts = ref<Counts>({ pending: 0, confirmed: 0, dismissed: 0 })
const countsReady = ref(false)
const countsSummary = shallowRef<HomeCountsSummary>({ state: 'not_requested' })
const control = useCamera()
const identityVersion = ref(0)
const realtimeFresh = computed(() => businessReady.value && connection.visible && connection.lastEventAt > 0 && clock.value * 1000 - connection.lastEventAt < 15000)
let events: EventSource | undefined
let eventsStartedAt = 0
let tick: number | undefined
let stopMonitoring: (() => void) | undefined
let authorityEpoch = 0
interface RequestToken { actor: string | null; epoch: number; generation: number; identity: number }
interface MeFlight { token: RequestToken; controller: AbortController; promise: Promise<void> }
let meFlight: MeFlight | undefined
let loginAttempt: { controller: AbortController } | undefined
let snapshotFlight: { token: RequestToken; promise: Promise<void> } | undefined
let disposed = false
let captureEpoch = 0
let ownStopIntent: number | undefined
let historySession = 'home-' + Date.now() + '-' + Math.random().toString(36).slice(2)
const historyKey = '__linlangNavigation'
const navigation = [
  { id: 'home', label: '业务首页', icon: LayoutDashboard, grades: [] },
  { id: 'screening', label: '智能筛查', icon: ScanFace, grades: [], displayOnly: true },
  { id: 'screening-history', label: '筛查历史', icon: ClipboardList, grades: [], displayOnly: true },
  { id: 'flow', label: '匿名人流', icon: Activity, grades: [], displayOnly: true },
  { id: 'office', label: '缉私办通', icon: ContactRound, grades: [], displayOnly: true },
  { id: 'big-screen', label: '数智大屏', icon: LayoutDashboard, grades: [], displayOnly: true },
  { id: 'dashboard', label: '实时总览', icon: LayoutDashboard, grades: ['camera.read'] },
  { id: 'records', label: '识别档案', icon: ContactRound, grades: ['subjects.read'] },
  { id: 'alerts', label: '告警复核', icon: Siren, grades: ['alerts.read'] },
  { id: 'assistant', label: '分析智能体', icon: Bot, grades: ['agent.use'] },
  { id: 'administration', label: '账号与权限', icon: ShieldCheck, grades: ['accounts.manage', 'roles.manage'] },
  { id: 'audit', label: '审计日志', icon: ClipboardList, grades: ['audit.read'] },
]
const visible = computed(() => navigation.filter(item => !user.value || item.id === 'home' || item.displayOnly || item.grades.some(can)))
const publicDescriptions: Record<string, string> = {
  screening: '图片、视频与网络来源的筛查工作区', 'screening-history': '查询筛查记录与任务详情',
  flow: '查看匿名人流与统计会话', office: '团队协作与消息记录', 'big-screen': '业务运行态势展示',
  dashboard: '摄像头、识别与采集会话', records: '参考照片、人员分类与档案管理',
  alerts: '查看候选抓拍并记录人工复核', assistant: '基于明确提问的辅助分析',
  administration: '账号与权限配置', audit: '操作记录与审计查询',
}
const publicModules = computed(() => visible.value.filter(item => item.id !== 'home'))
const routeContext = computed(() => ({ user: user.value,
  authenticated: connection.auth === 'authenticated' && !connection.locked,
  service: connection.phase, revalidating: connection.revalidating }))
const route = computed(() => resolveHomeRoute(navState.value.accepted.hash, routeContext.value))
const current = computed(() => { const resolved = route.value; return resolved.ok ? navigation.find(item => item.id === resolved.route.id) : undefined })
const page = computed(() => route.value.ok && route.value.state === 'available' ? route.value.route.id : null)
// Keep only an already-authorized component alive while offline. Its private view stays hidden.
const retainedPage = ref(page.value)
watch([page, () => user.value?.id, () => connection.auth, () => connection.locked], () => {
  if (!user.value || connection.locked || connection.auth === 'forbidden') retainedPage.value = null
  else if (businessReady.value && !connection.revalidating) retainedPage.value = page.value
}, { flush: 'sync' })
const homeRoute = computed(() => route.value.ok && route.value.route.id === 'home')
const screeningState = computed(() => createScreeningRouteState(routeContext.value, navState.value.accepted.hash,
  JSON.stringify([identityVersion.value, authorityEpoch, connection.generation, connection.auth, connection.locked]),
  String(navState.value.sequence)))
const screeningEntries = computed(() => page.value === 'screening' || page.value === 'screening-history' ? [screeningState.value] : [])
function navigateScreening(intent: ScreeningRouteIntent) {
  if (disposed) return
  const target = screeningNavigationTarget(screeningState.value, intent)
  if (target) navigate(target)
}
const navigationBusy = computed(() => !!navState.value.pending || !!navState.value.traversal)
const renderedDialogs = computed(() => {
  const intent = navState.value.pending
  return intent?.phase === 'prompt' ? [intent] : []
})
const homeCounts = computed<HomeCountsSummary>(() => {
  if (!can('alerts.read')) return { state: 'forbidden' }
  const value = countsSummary.value
  if ((value.state === 'ready' || value.state === 'stale') && value.accountId === user.value?.id) {
    return businessReady.value && !connection.revalidating ? value : { ...value, state: 'stale' }
  }
  return value
})
const authLabel = computed(() => connection.locked ? '本机已锁定' : connection.revalidating ? '正在重新核验会话权限' : connection.auth === 'forbidden' ? '账号访问被拒绝' : connection.auth === 'unknown' ? '登录状态尚未确认' : '')
function can(key: string) { return user.value?.permissions.includes(key) ?? false }
const canManageDictionaries = computed(() => can('subjects.read') && can('subjects.write') && can('accounts.manage'))
function requestToken(): RequestToken {
  return { actor: user.value?.id ?? null, epoch: authorityEpoch, generation: connection.generation, identity: identityVersion.value }
}
function owns(token: RequestToken) {
  return !disposed && token.actor === (user.value?.id ?? null) && token.epoch === authorityEpoch
    && token.generation === connection.generation && token.identity === identityVersion.value
}
function canApply(token: RequestToken) { return owns(token) && businessReady.value && !connection.revalidating }
function navigationContext(): NavigationContext {
  return { authority: JSON.stringify([user.value?.id, user.value?.permissions, identityVersion.value, authorityEpoch,
    connection.generation, connection.auth, connection.phase, connection.locked, connection.revalidating]),
    capture: captureEpoch, active: control.active.value || control.opening.value,
    homeAllowed: resolveHomeRoute('#home', routeContext.value).ok && connection.auth === 'authenticated'
      && !connection.locked && !connection.revalidating }
}
function writeHistory(mode: 'push' | 'replace', target: NavigationLocation, restart: boolean) {
  if (restart) historySession += ':' + navState.value.sequence
  const history: Partial<History> | undefined = window.history
  const write = mode === 'push' ? history?.pushState : history?.replaceState
  if (history && write) {
    const previous = history.state && typeof history.state === 'object' ? history.state : {}
    write.call(history, { ...previous,
      [historyKey]: { session: historySession, hash: target.hash, position: target.position } }, '', target.hash)
  } else if (location.hash !== target.hash) location.hash = target.hash
}
function browserLocation(): NavigationLocation {
  const marker = window.history?.state?.[historyKey]
  const parsed = parseHomeHash(location.hash)
  return { hash: parsed.ok ? parsed.hash : location.hash, position: marker?.session === historySession && marker.hash === location.hash
    && Number.isSafeInteger(marker.position) && marker.position >= 0 ? marker.position : null }
}
function applyNavigation(transition: NavigationTransition) {
  navState.value = transition.state
  for (const effect of transition.effects) {
    if (effect.type === 'write') {
      try { writeHistory(effect.mode, effect.location, effect.restart) }
      catch {
        // A denied URL write also makes cursor arithmetic untrustworthy.
        navState.value = { ...navState.value, accepted: { ...navState.value.accepted, position: null },
          browser: { hash: location.hash, position: null }, pending: null, traversal: null,
          notice: '浏览器未允许同步地址，页面选择以当前内容为准；历史位置尚未确认。' }
      }
    } else if (effect.type === 'go') {
      try {
        if (!window.history?.go) throw new Error('History unavailable')
        window.history.go(effect.delta)
      } catch { applyNavigation(failHomeHistory(navState.value, '历史位置无法恢复，已保留当前页面地址。')) }
    } else {
      const id = effect.intentId
      if (navState.value.pending?.id !== id || navState.value.pending.phase !== 'stopping') continue
      ownStopIntent = id
      try { control.stop() }
      catch {
        applyNavigation(invalidateHomeNavigation(navState.value, '未能确认采集已停止，未返回首页；请检查设备状态。'))
        continue
      } finally { ownStopIntent = undefined }
      applyNavigation(completeHomeNavigationStop(navState.value, id, navigationContext()))
    }
  }
}
function navigate(target: string) {
  const hash = target.startsWith('#') ? target : '#' + target
  const parsed = parseHomeHash(hash)
  applyNavigation(requestHomeNavigation(navState.value, { hash: parsed.ok ? parsed.hash : hash, position: null }, 'push', navigationContext()))
}
function onHash() { applyNavigation(requestHomeNavigation(navState.value, browserLocation(), 'traverse', navigationContext())) }
function confirmNavigation(id: number) { applyNavigation(confirmHomeNavigation(navState.value, id, navigationContext())) }
function cancelNavigation(id: number) { applyNavigation(cancelHomeNavigation(navState.value, id)) }
function explain(entry: HomeEntry) { navigate(entry.hash) }
function cancelNavigationContext() {
  const state = navState.value
  if (!state.pending && !state.traversal) return
  applyNavigation(invalidateHomeNavigation(state, '会话、权限或采集已变化，请重新选择页面。'))
}
function clearPrivate() {
  camera.value = null; countsReady.value = false; counts.value = { pending: 0, confirmed: 0, dismissed: 0 }
  countsSummary.value = { state: 'not_requested' }; snapshotFlight = undefined
}
function abandonMe() { const old = meFlight; meFlight = undefined; old?.controller.abort() }
function retireLogin(attempt = loginAttempt) {
  if (!attempt || loginAttempt !== attempt) return
  loginAttempt = undefined; attempt.controller.abort()
  password.value = ''; signingIn.value = false; initializing.value = false
}
function validUser(value: User) {
  return value && typeof value.id === 'string' && value.id.length > 0 && typeof value.username === 'string'
    && Array.isArray(value.permissions) && value.permissions.every(key => typeof key === 'string')
}
function validCounts(value: unknown): value is Counts {
  return !!value && typeof value === 'object' && ['pending', 'confirmed', 'dismissed'].every(key => {
    const count = (value as Record<string, unknown>)[key]
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
  })
}
function validCamera(value: unknown): value is Camera {
  if (!value || typeof value !== 'object') return false
  const source = value as Camera
  return Array.isArray(source.size) && typeof source.state === 'string'
    && (source.fps === undefined || (typeof source.fps === 'number' && Number.isFinite(source.fps)))
    && [source.faces, source.detections].every(items => items === undefined || (Array.isArray(items) && items.every(item => item && typeof item === 'object'
      && (item.score === undefined || (typeof item.score === 'number' && Number.isFinite(item.score)))
      && (item.box === undefined || (Array.isArray(item.box) && item.box.length === 4 && item.box.every(Number.isFinite))))))
}
function refreshSnapshot(): Promise<void> {
  if (!user.value || !businessReady.value || connection.revalidating) return Promise.resolve()
  if (snapshotFlight && owns(snapshotFlight.token)) return snapshotFlight.promise
  const token = requestToken()
  const flight = { token, promise: Promise.resolve() }
  snapshotFlight = flight
  flight.promise = Promise.allSettled([
    ...(can('camera.read') ? [api<unknown>('/api/camera').then(value => {
      if (canApply(token) && can('camera.read') && validCamera(value)) camera.value = value
    })] : []),
    ...(can('alerts.read') ? [api<unknown>('/api/alerts/counts').then(value => {
      if (!canApply(token) || !can('alerts.read')) return
      if (!validCounts(value)) throw new Error('告警汇总响应格式无效')
      acceptCounts(value, token)
    }).catch(() => {
      if (!canApply(token) || !can('alerts.read')) return
      const previous = countsSummary.value
      countsSummary.value = (previous.state === 'ready' || previous.state === 'stale') && previous.accountId === token.actor
        ? { ...previous, state: 'stale', detail: '汇总刷新失败，保留上次成功数据。' } : { state: 'unknown', detail: '汇总尚未成功读取。' }
    })] : []),
  ]).then(() => undefined).finally(() => { if (snapshotFlight === flight) snapshotFlight = undefined })
  return flight.promise
}
function acceptCounts(value: Counts, token: RequestToken) {
  if (!canApply(token) || !can('alerts.read') || !token.actor) return
  counts.value = { ...value }; countsReady.value = true
  countsSummary.value = { state: 'ready', value: { ...value }, accountId: token.actor, receivedAt: Date.now() / 1000 }
}
function closeEvents(stopCapture = false) {
  events?.close(); events = undefined; connection.lastEventAt = 0; eventsStartedAt = 0
  if (stopCapture) control.stop()
}
function reset() {
  authorityEpoch += 1; retireLogin(); abandonMe(); invalidateRequests(); closeEvents(true)
  user.value = null; clearPrivate(); cancelNavigationContext()
  connection.revalidating = false; initializing.value = false
  identityVersion.value += 1
}
const removeUnauthorized = onUnauthorized(() => { reset(); setAuthentication('anonymous'); loginError.value = '登录已失效，请重新登录' })
function bindEvents() {
  if (events || !businessReady.value || !connection.visible || !user.value) return
  if (!can('camera.read')) camera.value = null
  if (!can('alerts.read')) { countsReady.value = false; counts.value = { pending: 0, confirmed: 0, dismissed: 0 }; countsSummary.value = { state: 'forbidden' } }
  if (!can('camera.publish')) control.stop()
  if (!can('camera.read') && !can('alerts.read')) return
  const token = requestToken()
  const source = new EventSource('/api/events/live')
  events = source
  eventsStartedAt = Date.now()
  source.onmessage = event => {
    if (source !== events || !canApply(token) || !connection.visible) return
    try {
      const data = JSON.parse(event.data) as { camera?: Camera; counts?: Counts }
      if (!data || typeof data !== 'object' || Array.isArray(data) || (!data.camera && !data.counts)
          || (data.camera && !validCamera(data.camera)) || (data.counts && !validCounts(data.counts))) throw new Error('Invalid event')
      if (data.camera && can('camera.read')) camera.value = data.camera
      if (data.counts && can('alerts.read')) acceptCounts(data.counts, token)
      connection.lastEventAt = Date.now()
    } catch {
      closeEvents(true); connection.notice = '实时状态格式异常，采集已停止；请重新检测后手动开启。'; void probeStatus()
    }
  }
  source.onerror = () => {
    if (source !== events || !canApply(token)) return
    closeEvents(true)
    connection.notice = '实时连接已中断；采集已停止，恢复后请手动开启。'
    void probeStatus()
  }
  source.addEventListener('revoked', () => {
    if (source !== events || !canApply(token)) return
    closeEvents(true); setAuthentication('unknown'); void refreshUser()
  })
}
async function refreshUser() {
  if (signingIn.value) return
  if (meFlight && owns(meFlight.token) && !meFlight.controller.signal.aborted) return meFlight.promise
  abandonMe()
  if (disposed || connection.locked || !connection.visible || connection.phase !== 'ready') { initializing.value = false; return }
  const controller = new AbortController()
  const flight: MeFlight = { token: requestToken(), controller, promise: Promise.resolve() }
  meFlight = flight
  const currentRequest = () => meFlight === flight && !controller.signal.aborted && owns(flight.token)
  flight.promise = (async () => {
    try {
      const value = await api<User>('/api/me', { bypassGate: true, signal: controller.signal })
      if (!currentRequest() || connection.phase !== 'ready' || connection.locked || !connection.visible) return
      if (!validUser(value)) throw new Error('账号响应格式无效')
      const recovering = connection.auth !== 'authenticated' || connection.revalidating
      const changed = !!user.value && JSON.stringify(user.value) !== JSON.stringify(value)
      if (!user.value || changed) {
        authorityEpoch += 1; invalidateRequests(); closeEvents(changed); clearPrivate(); cancelNavigationContext(); identityVersion.value += 1
      }
      connection.revalidating = false
      user.value = value; setAuthentication('authenticated'); loginError.value = ''
      flight.token = requestToken()
      if (recovering || changed) connection.refreshVersion += 1
      if (!events) { await nextTick(); await refreshSnapshot(); await settlePageReads() }
      if (currentRequest()) bindEvents()
    } catch (error) {
      if (!currentRequest()) return
      closeEvents(true)
      if (error instanceof ApiError && error.status === 401) { reset(); setAuthentication('anonymous') }
      else {
        setAuthentication(error instanceof ApiError && error.status === 403 ? 'forbidden' : 'unknown'); loginError.value = errorText(error)
        if (meFlight === flight) flight.token = requestToken()
      }
    } finally {
      if (meFlight === flight) {
        meFlight = undefined
        if (owns(flight.token)) { initializing.value = false; connection.revalidating = false }
      }
    }
  })()
  return flight.promise
}
async function recheck() {
  await probeStatus()
}
async function login() {
  if (signingIn.value || disposed) return
  const attempt = { controller: new AbortController() }
  loginAttempt = attempt
  signingIn.value = true; loginError.value = ''; connection.notice = ''
  authorityEpoch += 1
  abandonMe(); cancelNavigationContext()
  let token = requestToken()
  const currentAttempt = () => loginAttempt === attempt && owns(token)
  try {
    if (connection.phase !== 'ready') await probeStatus()
    if (!currentAttempt()) return
    if (connection.phase !== 'ready') throw new ApiError(0, serviceMessage.value, 'SERVICE_UNCONFIRMED', 'unavailable')
    const value = await api<User>('/api/login', { ...json('POST', { username: username.value.trim(), password: password.value }), bypassGate: true, signal: attempt.controller.signal })
    if (!currentAttempt()) return
    if (!validUser(value)) throw new Error('账号响应格式无效')
    invalidateRequests(); closeEvents(true); clearPrivate(); user.value = value; connection.revalidating = false; setLocalLock(false); setAuthentication('authenticated')
    identityVersion.value += 1; connection.refreshVersion += 1
    token = requestToken()
    await nextTick(); await refreshSnapshot(); await settlePageReads()
    if (currentAttempt()) bindEvents()
  } catch (error) {
    if (currentAttempt()) { loginError.value = errorText(error); if (error instanceof ApiError && error.status === 403) setAuthentication('forbidden') }
  } finally { retireLogin(attempt) }
}
async function logout() {
  const reachable = connection.phase === 'ready'
  setLocalLock(true); reset(); connection.revalidating = false; setAuthentication('unknown'); password.value = ''; signingIn.value = false
  loginError.value = '本机已清屏并锁定，尚未确认服务端注销。'
  if (!reachable) return
  const token = requestToken()
  try {
    await api('/api/logout', { method: 'POST', bypassGate: true })
    if (owns(token)) { setAuthentication('anonymous'); loginError.value = '已退出登录。' }
  } catch (error) {
    if (!owns(token)) return
    if (error instanceof ApiError && error.status === 401) { setAuthentication('anonymous'); loginError.value = '服务端会话已失效，本机已锁定。' }
    else loginError.value = '本机已清屏并锁定，但服务端注销未确认。恢复后请重新登录。'
  }
}
watch(() => [connection.phase, connection.auth, connection.visible], () => {
  if (!businessReady.value) { closeEvents(true); if (connection.phase !== 'ready') { abandonMe(); initializing.value = false } }
  else if (!connection.visible) closeEvents()
}, { flush: 'sync' })
watch(() => navigationContext().authority, cancelNavigationContext, { flush: 'sync' })
watch(() => [control.active.value, control.opening.value, control.activeDeviceId.value], () => {
  captureEpoch += 1
  if (ownStopIntent === undefined) cancelNavigationContext()
}, { flush: 'sync' })
watch(() => [user.value?.id, connection.auth === 'forbidden', connection.locked, can('alerts.read'), can('camera.read')], () => {
  if (connection.locked || connection.auth === 'forbidden' || !user.value) clearPrivate()
  else {
    if (countsSummary.value.state === 'ready' || countsSummary.value.state === 'stale') {
      if (countsSummary.value.accountId !== user.value.id || !can('alerts.read')) {
        countsSummary.value = { state: can('alerts.read') ? 'not_requested' : 'forbidden' }
        countsReady.value = false; counts.value = { pending: 0, confirmed: 0, dismissed: 0 }
      }
    }
    if (!can('camera.read')) camera.value = null
  }
}, { flush: 'sync' })
watch(() => connection.probeVersion, () => {
  initializing.value = false
  if (connection.phase === 'ready' && connection.visible && !connection.locked && connection.auth !== 'anonymous') void refreshUser()
})
watch(() => connection.visible, async value => {
  if (!value) return
  const token = requestToken()
  await probeStatus()
  if (!owns(token) || !connection.visible) return
  if (connection.phase === 'ready' && !connection.locked && connection.auth !== 'anonymous') await refreshUser()
  else connection.revalidating = false
})
onMounted(() => {
  stopMonitoring = startStatusMonitoring()
  tick = window.setInterval(() => {
    clock.value = Date.now() / 1000
    if (events && connection.visible && clock.value * 1000 - (connection.lastEventAt || eventsStartedAt) > 15000) {
      closeEvents(true); connection.notice = '实时状态已过期，请重新检测服务。'; void probeStatus()
    }
  }, 1000)
  window.addEventListener('hashchange', onHash)
  window.addEventListener('popstate', onHash)
  try { writeHistory('replace', navState.value.accepted, false) } catch { /* navigation remains fail-closed */ }
})
onBeforeUnmount(() => {
  disposed = true; authorityEpoch += 1; retireLogin(); abandonMe(); closeEvents(true)
  stopMonitoring?.(); removeUnauthorized(); window.clearInterval(tick); window.removeEventListener('hashchange', onHash); window.removeEventListener('popstate', onHash)
})
</script>

<template>
  <div class="shell" :class="{ collapsed }">
    <aside class="sidebar">
      <div class="brand"><div class="brand-mark"><ScanFace :size="23" /></div>
        <div class="brand-text"><b>临澜港</b><span>视觉分析台</span></div>
      </div>
      <nav aria-label="主菜单">
        <button v-for="item in visible" :key="item.id" :title="item.label" :aria-label="item.label" type="button"
          :class="{ selected: current?.id === item.id }" :aria-current="current?.id === item.id ? 'page' : undefined" :disabled="navigationBusy"
          @click="navigate(item.id)">
          <component :is="item.icon" :size="18" /><span>{{ item.label }}</span>
          <b v-if="item.id === 'alerts' && counts.pending && realtimeFresh">{{ counts.pending }}</b>
        </button>
      </nav>
      <div class="sidebar-bottom">
        <button class="collapse-control" type="button" :title="collapsed ? '展开菜单' : '折叠菜单'" @click="collapsed = !collapsed">
          <component :is="collapsed ? PanelLeftOpen : PanelLeftClose" :size="18" /><span>折叠菜单</span>
        </button>
        <div class="account-strip">
          <div class="avatar"><UserRound :size="17" /></div>
          <div class="account-text"><strong>{{ user?.username ?? '访客预览' }}</strong>
            <span>{{ user ? (businessReady && !connection.revalidating ? user.role : '会话待核验') : '登录后核验权限' }}</span></div>
          <button v-if="user" class="icon-button logout" title="退出登录" type="button" @click="logout"><LogOut :size="17" /></button>
        </div>
      </div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumb"><span>监控中心</span><span class="divider">/</span><strong>{{ current?.label ?? '工作台' }}</strong></div>
        <div class="top-meta">
          <span class="top-system"><Activity :size="15" /><span>{{ businessReady && !connection.revalidating ? '业务工作台' : '前端浏览' }}</span></span>
          <span class="top-clock"><Clock3 :size="15" />{{ formatTime(clock) }} <small>CST</small></span>
        </div>
      </header>
      <main class="content">
        <section v-if="!businessReady || connection.revalidating || connection.notice" class="service-banner" role="status">
          <div><strong>{{ serviceMessage }}</strong><p>{{ authLabel || connection.notice }}</p>
            <small v-if="connection.status.checked_at">最后检测 {{ formatTime(connection.status.checked_at) }}{{ connection.status.stale ? '（状态已过期）' : '' }}</small></div>
          <button class="button" type="button" :disabled="connection.probing" @click="recheck">重新检测</button>
          <button v-if="connection.notice && businessReady" class="text-button" type="button" @click="connection.notice = ''">关闭提示</button>
        </section>
        <p v-if="navState.notice" class="feedback" role="status">{{ navState.notice }}</p>
        <section v-for="intent in renderedDialogs" :key="intent.id" class="card navigation-confirm" role="dialog" aria-modal="true" aria-labelledby="leave-capture-title">
          <h2 id="leave-capture-title">停止采集并返回业务首页？</h2>
          <p>当前摄像头采集或设备授权仍在进行。确认将释放设备；之后需要手动重新开启。</p>
          <div><button class="button" type="button" @click="cancelNavigation(intent.id)">取消，保留采集</button>
            <button class="button primary" type="button" @click="confirmNavigation(intent.id)">停止采集并返回</button></div>
        </section>
        <section v-if="!user || !businessReady || connection.revalidating" class="public-workspace" :class="{ 'has-login': !user }" aria-label="前端工作台">
          <div class="public-main">
            <header class="page-head"><div><p class="shell-eyebrow">临澜港 · 口岸视觉分析</p>
              <h1>{{ homeRoute ? '业务首页' : current?.label ?? '页面不可用' }}</h1>
              <p>页面与导航可继续浏览，业务内容将在服务可用并完成身份核验后加载。</p></div></header>
            <template v-if="homeRoute">
              <section class="card shell-intro">
                <ScanFace :size="32" aria-hidden="true" /><div><h2>视觉研判，从这里开始</h2>
                  <p>{{ user ? '业务连接暂不可用。当前草稿保留在本次会话，重新核验后继续。' : '浏览功能入口与运行状态；登录后按账号权限进入业务工作区。' }}</p></div>
              </section>
              <div class="public-modules" aria-label="功能入口">
                <button v-for="item in publicModules" :key="item.id" type="button" class="card public-module"
                  :data-public-module="item.id" @click="navigate(item.id)">
                  <component :is="item.icon" :size="21" aria-hidden="true" />
                  <span><strong>{{ item.label }}</strong><small>{{ publicDescriptions[item.id] }}</small>
                    <em>{{ user ? '业务内容暂不可用' : '登录后核验权限' }}</em></span><ArrowRight :size="15" aria-hidden="true" />
                </button>
              </div>
            </template>
            <section v-else class="card module-unavailable" role="status" :data-module-unavailable="route.ok ? route.route.id : 'unknown'">
              <CircleAlert :size="27" aria-hidden="true" />
              <h2>{{ !route.ok ? '页面地址无效' : connection.auth === 'forbidden' ? '账号访问被拒绝' : '业务内容暂不可用' }}</h2>
              <p>{{ !route.ok ? route.message : user ? '当前内容暂不展示。恢复连接后将重新核验身份与权限，不会自动提交操作。' : '请在服务恢复后登录，核验权限后查看此模块的数据。' }}</p>
              <div class="shell-actions"><button class="button" type="button" :disabled="connection.probing" @click="recheck">重新检测服务</button>
                <button class="text-button" type="button" @click="navigate('home')">返回业务首页</button></div>
            </section>
            <section class="card shell-status" aria-label="模块可用性">
              <div><span>业务连接</span><strong>{{ stateLabels[connection.status.home] ?? '待确认' }}</strong></div>
              <div><span>人脸模型</span><strong>{{ stateLabels[connection.status.models.face] }}</strong></div>
              <div><span>物体模型</span><strong>{{ stateLabels[connection.status.models.object] }}</strong></div>
              <div><span>业务数据</span><strong>尚未核验</strong></div>
            </section>
          </div>
          <form v-if="!user" class="card login-form shell-login" @submit.prevent="login">
            <div class="login-icon"><ShieldCheck :size="25" /></div><h2>登录分析台</h2>
            <p class="dim">登录后查看获授的业务内容。</p>
            <section class="service-panel" aria-live="polite"><strong>{{ serviceMessage }}</strong><span v-if="authLabel">{{ authLabel }}</span>
              <button class="text-button" type="button" :disabled="connection.probing" @click="recheck">重新检测服务</button></section>
            <label>用户名<input v-model="username" autocomplete="username" placeholder="请输入用户名" required /></label>
            <label>密码<input v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" required /></label>
            <p v-if="loginError" class="feedback error" role="alert">{{ loginError }}</p>
            <button class="button primary login-submit" :disabled="signingIn || connection.phase !== 'ready'">
              {{ signingIn ? '登录中…' : connection.phase === 'ready' ? '进入系统' : '等待业务服务恢复' }}<ArrowRight :size="17" /></button>
          </form>
        </section>
        <div class="service-content" data-business-content
          :hidden="!user || !businessReady || connection.revalidating"
          :inert="!user || !businessReady || connection.revalidating || navigationBusy" :aria-hidden="!user || !businessReady || connection.revalidating || navigationBusy">
        <Home v-if="retainedPage === 'home'" :user="user" :authenticated="routeContext.authenticated" :service="connection.phase"
          :revalidating="connection.revalidating" :counts="homeCounts" :allow-summary-refresh="false" @navigate="navigate" @explain="explain" />
        <section v-else-if="page === 'screening' || page === 'screening-history'" class="screening-pages" aria-label="智能筛查工作区">
          <template v-for="entry in screeningEntries" :key="entry.key">
            <nav class="screening-tabs" aria-label="筛查页面">
              <button v-for="mode in (['images', 'video', 'camera'] as const)" :key="mode" class="button" type="button"
                :aria-current="page === 'screening' && entry.mode === mode ? 'page' : undefined"
                @click="navigateScreening({ key: entry.key, target: '#screening?mode=' + mode })">{{ { images: '静态图片', video: '视频抽帧', camera: '网络摄像来源' }[mode] }}</button>
              <button class="button" type="button" :aria-current="page === 'screening-history' && !entry.detailId ? 'page' : undefined"
                @click="navigateScreening({ key: entry.key, target: '#screening-history' })">筛查历史</button>
            </nav>
            <FeatureUnavailable title="筛查任务与历史服务尚未接入" state="unavailable"
              reason="页面展示已接入；任务、模型能力和历史记录服务尚未接入，当前不能开始筛查，也不能确认历史是否为空。现有识别档案及告警不会被当作筛查记录。" @back="navigate('home')" />
            <template v-if="page === 'screening'">
              <h1>{{ { images: '静态图片筛查', video: '视频抽帧筛查', camera: '网络摄像来源筛查' }[entry.mode] }}</h1>
              <ScreeningProgress :context="entry.context" :view="entry.progress" />
              <ScreeningResults :context="entry.context" :view="entry.results" />
            </template>
            <TaskDetail v-else-if="entry.detailId" :context="entry.context" :query="entry.detailQuery" :view="entry.detail" />
            <ScreeningHistory v-else :context="entry.context" :query="entry.historyQuery" :view="entry.history" />
          </template>
        </section>
        <Dashboard :key="'dashboard:' + identityVersion" :live-fresh="realtimeFresh" v-else-if="retainedPage === 'dashboard'" :camera="camera" :counts="can('alerts.read') && countsReady ? counts : null"
          :can-publish="can('camera.publish')" :can-enroll="can('subjects.read') && can('subjects.write')"
          :control="control" @open-alerts="navigate('alerts')" />
        <Records :key="'records:' + identityVersion" v-else-if="retainedPage === 'records'" :editable="can('subjects.write')" :can-manage-dictionaries="canManageDictionaries" />
        <Alerts :key="'alerts:' + identityVersion + ':' + connection.refreshVersion" v-else-if="retainedPage === 'alerts' && countsReady" :counts="counts" :can-review="can('alerts.review')" />
        <div v-else-if="page === 'alerts'" class="card empty" role="status">告警汇总尚未加载或暂不可用，正在核对状态。</div>
        <Assistant :key="'assistant:' + identityVersion" v-else-if="retainedPage === 'assistant'" :can-attach="can('subjects.read')"
          :can-capture="can('camera.read')" :camera-state="camera?.state" :preferred-mode="camera?.mode" />
        <Administration :key="'admin:' + identityVersion + ':' + connection.refreshVersion" v-else-if="user && (retainedPage === 'administration' || retainedPage === 'audit')"
          :audit="retainedPage === 'audit'" :can-accounts="can('accounts.manage')" :can-roles="can('roles.manage')" :current-user-id="user.id" />
        <FeatureUnavailable v-else :title="current?.label ?? '页面不可用'" :state="route.ok && route.state !== 'available' ? route.state : 'unavailable'"
          :reason="route.ok ? route.reason : route.message" @back="navigate('home')" />
      </div>
        <SystemFooter :version="packageInfo.version" :management="page === 'administration' || page === 'audit'" />
      </main>
    </div>
  </div>
</template>

<style scoped>
.navigation-confirm { display: grid; gap: 14px; padding: 22px; margin-bottom: 18px; }
.navigation-confirm > div { display: flex; flex-wrap: wrap; gap: 12px; }
.screening-pages { display: grid; gap: 18px; }
.screening-tabs { display: flex; gap: 10px; flex-wrap: wrap; }
</style>
