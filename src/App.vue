<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Activity, ArrowRight, Bot, ClipboardList, Clock3, ContactRound, LayoutDashboard,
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

const user = ref<User | null>(null)
const initializing = ref(true)
const loginError = ref('')
const username = ref('')
const password = ref('')
const signingIn = ref(false)
const page = ref(location.hash.slice(1) || 'dashboard')
const collapsed = ref(false)
const clock = ref(Date.now() / 1000)
const camera = ref<Camera | null>(null)
const counts = ref<Counts>({ pending: 0, confirmed: 0, dismissed: 0 })
const countsReady = ref(false)
const control = useCamera()
const identityVersion = ref(0)
const realtimeFresh = computed(() => businessReady.value && connection.visible && connection.lastEventAt > 0 && clock.value * 1000 - connection.lastEventAt < 15000)
let events: EventSource | undefined
let eventsStartedAt = 0
let tick: number | undefined
let stopMonitoring: (() => void) | undefined
let authorityEpoch = 0
let meRequest: Promise<void> | undefined
let meController: AbortController | undefined
let disposed = false
const navigation = [
  { id: 'dashboard', label: '实时总览', icon: LayoutDashboard, grades: ['camera.read'] },
  { id: 'records', label: '识别档案', icon: ContactRound, grades: ['subjects.read'] },
  { id: 'alerts', label: '告警复核', icon: Siren, grades: ['alerts.read'] },
  { id: 'assistant', label: '分析智能体', icon: Bot, grades: ['agent.use'] },
  { id: 'administration', label: '账号与权限', icon: ShieldCheck, grades: ['accounts.manage', 'roles.manage'] },
  { id: 'audit', label: '审计日志', icon: ClipboardList, grades: ['audit.read'] },
]
const visible = computed(() => navigation.filter(item => item.grades.some(can)))
const current = computed(() => visible.value.find(item => item.id === page.value) ?? visible.value[0])
const authLabel = computed(() => connection.locked ? '本机已锁定' : connection.revalidating ? '正在重新核验会话权限' : connection.auth === 'forbidden' ? '账号访问被拒绝' : connection.auth === 'unknown' ? '登录状态尚未确认' : '')
function can(key: string) { return user.value?.permissions.includes(key) ?? false }
const canManageDictionaries = computed(() => can('subjects.read') && can('subjects.write') && can('accounts.manage'))
function navigate(target: string) { location.hash = target; page.value = target; if (!businessReady.value) void probeStatus() }
function onHash() { page.value = location.hash.slice(1) }
function validCounts(value: unknown): value is Counts {
  return !!value && typeof value === 'object' && ['pending', 'confirmed', 'dismissed'].every(key => {
    const count = (value as Record<string, unknown>)[key]
    return typeof count === 'number' && Number.isFinite(count) && count >= 0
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
async function refreshSnapshot() {
  const generation = connection.generation
  await Promise.allSettled([
    ...(can('camera.read') ? [api<unknown>('/api/camera').then(value => {
      if (generation === connection.generation && businessReady.value && validCamera(value)) camera.value = value
    })] : []),
    ...(can('alerts.read') ? [api<unknown>('/api/alerts/counts').then(value => {
      if (generation === connection.generation && businessReady.value && validCounts(value)) { counts.value = value; countsReady.value = true }
    })] : []),
  ])
}
function closeEvents(stopCapture = false) {
  events?.close(); events = undefined; connection.lastEventAt = 0; eventsStartedAt = 0
  if (stopCapture) control.stop()
}
function reset() {
  authorityEpoch += 1; meController?.abort(); invalidateRequests(); closeEvents(true)
  user.value = null; camera.value = null; countsReady.value = false; counts.value = { pending: 0, confirmed: 0, dismissed: 0 }
  identityVersion.value += 1
}
const removeUnauthorized = onUnauthorized(() => { reset(); setAuthentication('anonymous'); loginError.value = '登录已失效，请重新登录' })
function bindEvents() {
  if (events || !businessReady.value || !connection.visible || !user.value) return
  if (!can('camera.read')) camera.value = null
  if (!can('alerts.read')) counts.value = { pending: 0, confirmed: 0, dismissed: 0 }
  if (!can('camera.publish')) control.stop()
  if (!can('camera.read') && !can('alerts.read')) return
  let generation = connection.generation
  const source = new EventSource('/api/events/live')
  events = source
  eventsStartedAt = Date.now()
  source.onmessage = event => {
    if (source !== events || generation !== connection.generation || !businessReady.value) return
    try {
      const data = JSON.parse(event.data) as { camera?: Camera; counts?: Counts }
      if (!data || typeof data !== 'object' || Array.isArray(data) || (!data.camera && !data.counts)
          || (data.camera && !validCamera(data.camera)) || (data.counts && !validCounts(data.counts))) throw new Error('Invalid event')
      if (data.camera) camera.value = data.camera
      if (data.counts) { counts.value = data.counts; countsReady.value = true }
      connection.lastEventAt = Date.now()
    } catch {
      closeEvents(true); connection.notice = '实时状态格式异常，采集已停止；请重新检测后手动开启。'; void probeStatus()
    }
  }
  source.onerror = () => {
    if (source !== events) return
    closeEvents(true)
    connection.notice = '实时连接已中断；采集已停止，恢复后请手动开启。'
    void probeStatus()
  }
  source.addEventListener('revoked', () => {
    if (source !== events) return
    closeEvents(true); setAuthentication('unknown'); void refreshUser()
  })
}
async function refreshUser() {
  if (meRequest) return meRequest
  if (disposed || connection.locked || !connection.visible || connection.phase !== 'ready') { initializing.value = false; return }
  const epoch = authorityEpoch
  let generation = connection.generation
  const controller = new AbortController()
  meController = controller
  meRequest = (async () => {
    try {
      const value = await api<User>('/api/me', { bypassGate: true, signal: controller.signal })
      if (disposed || controller.signal.aborted || epoch !== authorityEpoch || generation !== connection.generation || connection.phase !== 'ready') return
      if (!value || typeof value.id !== 'string' || !Array.isArray(value.permissions)) throw new Error('账号响应格式无效')
      const recovering = connection.auth !== 'authenticated' || connection.revalidating
      const changed = !!user.value && JSON.stringify(user.value) !== JSON.stringify(value)
      if (changed) { invalidateRequests(); generation = connection.generation; closeEvents(true); identityVersion.value += 1 }
      connection.revalidating = false
      user.value = value; setAuthentication('authenticated'); loginError.value = ''
      if (recovering || changed) connection.refreshVersion += 1
      if (!events) { await nextTick(); await refreshSnapshot(); await settlePageReads() }
      if (!disposed && !controller.signal.aborted && epoch === authorityEpoch && generation === connection.generation) bindEvents()
    } catch (error) {
      if (disposed || controller.signal.aborted || epoch !== authorityEpoch) return
      closeEvents(true)
      if (error instanceof ApiError && error.status === 401) { reset(); setAuthentication('anonymous') }
      else { setAuthentication(error instanceof ApiError && error.status === 403 ? 'forbidden' : 'unknown'); loginError.value = errorText(error) }
    } finally { initializing.value = false; if (meController === controller) { meController = undefined; connection.revalidating = false }; meRequest = undefined }
  })()
  return meRequest
}
async function recheck() {
  await probeStatus()
}
async function login() {
  if (signingIn.value) return
  signingIn.value = true; loginError.value = ''; connection.notice = ''
  const epoch = ++authorityEpoch
  meController?.abort()
  try {
    if (connection.phase !== 'ready') await probeStatus()
    if (connection.phase !== 'ready') throw new ApiError(0, serviceMessage.value, 'SERVICE_UNCONFIRMED', 'unavailable')
    const value = await api<User>('/api/login', { ...json('POST', { username: username.value.trim(), password: password.value }), bypassGate: true })
    if (disposed || epoch !== authorityEpoch) return
    if (!value || !Array.isArray(value.permissions)) throw new Error('账号响应格式无效')
    invalidateRequests(); user.value = value; connection.revalidating = false; setLocalLock(false); setAuthentication('authenticated')
    identityVersion.value += 1; connection.refreshVersion += 1
    if (!current.value || !visible.value.some(item => item.id === page.value)) navigate(current.value?.id ?? '')
    await nextTick(); await refreshSnapshot(); await settlePageReads()
    if (!disposed && epoch === authorityEpoch) bindEvents()
  } catch (error) {
    if (epoch === authorityEpoch) { loginError.value = errorText(error); if (error instanceof ApiError && error.status === 403) setAuthentication('forbidden') }
  } finally { if (epoch === authorityEpoch) { password.value = ''; signingIn.value = false }; initializing.value = false }
}
async function logout() {
  const reachable = connection.phase === 'ready'
  setLocalLock(true); reset(); connection.revalidating = false; setAuthentication('unknown'); password.value = ''; signingIn.value = false
  loginError.value = '本机已清屏并锁定，尚未确认服务端注销。'
  if (!reachable) return
  const epoch = authorityEpoch
  try {
    await api('/api/logout', { method: 'POST', bypassGate: true })
    if (epoch === authorityEpoch) { setAuthentication('anonymous'); loginError.value = '已退出登录。' }
  } catch (error) {
    if (epoch !== authorityEpoch) return
    if (error instanceof ApiError && error.status === 401) { setAuthentication('anonymous'); loginError.value = '服务端会话已失效，本机已锁定。' }
    else loginError.value = '本机已清屏并锁定，但服务端注销未确认。恢复后请重新登录。'
  }
}
watch(() => [connection.phase, connection.auth, connection.visible], () => {
  if (!businessReady.value) { closeEvents(true); if (connection.phase !== 'ready') meController?.abort() }
  else if (!connection.visible) closeEvents()
}, { flush: 'sync' })
watch(() => connection.probeVersion, () => {
  initializing.value = false
  if (connection.phase === 'ready' && connection.visible && !connection.locked && connection.auth !== 'anonymous') void refreshUser()
})
watch(() => connection.visible, async value => {
  if (!value) return
  await probeStatus()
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
})
onBeforeUnmount(() => {
  disposed = true; authorityEpoch += 1; meController?.abort(); closeEvents(true)
  stopMonitoring?.(); removeUnauthorized(); window.clearInterval(tick); window.removeEventListener('hashchange', onHash)
})
</script>

<template>
  <div v-if="!user" class="login-shell">
    <aside class="login-visual">
      <div class="brand login-brand"><div class="brand-mark"><ScanFace :size="27" /></div>
        <div><b>临澜港</b><span>视觉分析台</span></div>
      </div>
      <div class="login-reticle" aria-hidden="true"><ScanFace :size="96" :stroke-width="0.9" /></div>
      <div class="login-intro"><h1>口岸视觉分析</h1><p>实时监控、人员档案与候选告警复核</p></div>
    </aside>
    <main class="login-pane">
      <form class="login-form" @submit.prevent="login">
        <div class="login-icon"><ShieldCheck :size="25" /></div>
        <h2>登录分析台</h2>
        <section class="service-panel" aria-live="polite">
          <strong>{{ serviceMessage }}</strong>
          <span v-if="authLabel">{{ authLabel }}</span>
          <span>人脸：{{ stateLabels[connection.status.models.face] }} · 物体：{{ stateLabels[connection.status.models.object] }}</span>
          <button class="button" type="button" :disabled="connection.probing" @click="recheck">{{ connection.probing ? '正在检测…' : '重新检测服务' }}</button>
        </section>
        <label>用户名<input v-model="username" autocomplete="username" placeholder="请输入用户名" required /></label>
        <label>密码<input v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" required /></label>
        <p v-if="loginError" class="feedback error" role="alert">{{ loginError }}</p>
        <button class="button primary login-submit" :disabled="signingIn">
          {{ initializing ? '连接中…' : signingIn ? '登录中…' : '进入系统' }}<ArrowRight :size="17" />
        </button>
      </form>
    </main>
  </div>
  <div v-else class="shell" :class="{ collapsed }">
    <aside class="sidebar">
      <div class="brand"><div class="brand-mark"><ScanFace :size="23" /></div>
        <div class="brand-text"><b>临澜港</b><span>视觉分析台</span></div>
      </div>
      <nav aria-label="主菜单">
        <button v-for="item in visible" :key="item.id" :title="item.label" type="button"
          :class="{ selected: current?.id === item.id }" :aria-current="current?.id === item.id ? 'page' : undefined"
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
          <div class="account-text"><strong>{{ user.username }}</strong><span>{{ user.role }}</span></div>
          <button class="icon-button logout" title="退出登录" type="button" @click="logout"><LogOut :size="17" /></button>
        </div>
      </div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumb"><span>监控中心</span><span class="divider">/</span><strong>{{ current?.label ?? '工作台' }}</strong></div>
        <div class="top-meta">
          <span class="top-system"><Activity :size="15" /><span>单路演示</span></span>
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
        <div class="service-content" :class="{ 'is-unverified': !businessReady || connection.revalidating }">
        <div v-if="!businessReady || connection.revalidating" class="service-cover"><strong>{{ authLabel || '服务暂不可用' }}</strong><p>下方为上次已加载内容，尚未确认有效；恢复后将核验权限并刷新。</p><button class="button" type="button" @click="recheck">重新检测</button></div>
        <div :inert="!businessReady || connection.revalidating" :aria-hidden="!businessReady || connection.revalidating">
        <Dashboard :key="'dashboard:' + identityVersion" :live-fresh="realtimeFresh" v-if="current?.id === 'dashboard'" :camera="camera" :counts="can('alerts.read') ? counts : null"
          :can-publish="can('camera.publish')" :can-enroll="can('subjects.read') && can('subjects.write')"
          :control="control" @open-alerts="navigate('alerts')" />
        <Records :key="'records:' + identityVersion" v-else-if="current?.id === 'records'" :editable="can('subjects.write')" :can-manage-dictionaries="canManageDictionaries" />
        <Alerts :key="'alerts:' + identityVersion + ':' + connection.refreshVersion" v-else-if="current?.id === 'alerts' && countsReady" :counts="counts" :can-review="can('alerts.review')" />
        <div v-else-if="current?.id === 'alerts'" class="card empty" role="status">告警汇总尚未加载或暂不可用，正在核对状态。</div>
        <Assistant :key="'assistant:' + identityVersion" v-else-if="current?.id === 'assistant'" :can-attach="can('subjects.read')"
          :can-capture="can('camera.read')" :camera-state="camera?.state" :preferred-mode="camera?.mode" />
        <Administration :key="'admin:' + identityVersion + ':' + connection.refreshVersion" v-else-if="current?.id === 'administration' || current?.id === 'audit'"
          :audit="current.id === 'audit'" :can-accounts="can('accounts.manage')" :can-roles="can('roles.manage')" :current-user-id="user.id" />
        <div v-else class="empty card">当前账号尚未分配工作台权限</div>
      </div></div>
      </main>
    </div>
  </div>
</template>
