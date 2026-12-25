<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ClipboardList, Plus, ShieldCheck, UsersRound, X } from 'lucide-vue-next'
import { api, businessReady, connection, errorText, formatTime, json } from './api'

interface Role { id: string; name: string; permissions: string[]; preset: boolean }
interface Account { id: string; username: string; role_id: string; enabled: boolean }
interface Audit { id: string; actor: string; action: string; target: string; created_at: number }
const props = defineProps<{ audit: boolean; canAccounts: boolean; canRoles: boolean; currentUserId: string }>()
const accounts = ref<Account[]>([])
const accountsLoaded = ref(false)
const accountFilters = reactive({ username: '', role_id: '', state: '' })
const appliedAccountFilters = reactive({ ...accountFilters })
const filteredAccounts = computed(() => accounts.value.filter(row =>
  (!appliedAccountFilters.username || row.username.toLowerCase().includes(appliedAccountFilters.username))
  && (!appliedAccountFilters.role_id || row.role_id === appliedAccountFilters.role_id)
  && (!appliedAccountFilters.state || row.enabled === (appliedAccountFilters.state === 'enabled')),
))
const roles = ref<Role[]>([])
const rolesReady = ref(false)
const fixedRoles = computed(() => rolesReady.value && roles.value.length > 0 && roles.value.every(role => role.preset))
const canCreateAccount = computed(() => props.canAccounts && rolesReady.value && businessReady.value && !connection.revalidating)
const canEditRoles = computed(() => props.canRoles && rolesReady.value && !fixedRoles.value)
const permissions = ref<Record<string, string>>({})
const audits = ref<Audit[]>([])
const error = ref('')
const busy = ref(false)
const mode = ref<'account' | 'role' | null>(null)
const accountForm = reactive({ id: '', username: '', password: '', role_id: '', enabled: true })
const roleForm = reactive({ id: '', name: '', permissions: [] as string[] })
const editingSelf = computed(() => mode.value === 'account' && accountForm.id === props.currentUserId)
let disposed = false
let authority = 0
let readSequence = 0
let editorSequence = 0
let saving: { authority: number; editor: number; mode: typeof mode.value; id: string } | undefined
const rolesUnavailable = '角色列表尚未成功加载或没有可用角色，暂时不能创建或保存账号。'
const auditLabels: Record<string, string> = {
  'account.login': '登录', 'account.logout': '退出登录', 'account.create': '创建账号',
  'account.update': '更新账号', 'account.bootstrap': '初始化管理员', 'role.create': '创建角色',
  'role.update': '更新角色', 'subject.create': '新建档案', 'subject.update': '更新档案',
  'photo.add': '添加照片', 'photo.delete': '删除照片', 'template.retry': '重建模板',
  'template.published': '发布模板', 'template.failed': '模板任务失败', 'alert.create': '生成告警',
  'alert.confirmed': '确认候选', 'alert.dismissed': '排除候选', 'agent.chat': '分析查询',
  'agent.attach.upload': '上传分析图片', 'agent.attach.snapshot': '选取摄像头抓拍',
  'camera.mode': '切换识别模式',
}

function clearAccountDraft() {
  Object.assign(accountForm, { id: '', username: '', password: '', role_id: '', enabled: true })
  Object.assign(roleForm, { id: '', name: '', permissions: [] })
}
function closeEditor() {
  editorSequence += 1
  mode.value = null; clearAccountDraft(); error.value = ''
}
function validRoles(value: unknown): value is { roles: Role[]; permissions: Record<string, string> } {
  if (!value || typeof value !== 'object') return false
  const data = value as { roles?: unknown; permissions?: unknown }
  if (!Array.isArray(data.roles) || !data.permissions || typeof data.permissions !== 'object' || Array.isArray(data.permissions)
      || !Object.values(data.permissions).every(label => typeof label === 'string')) return false
  const ids = new Set<string>()
  return data.roles.every(role => {
    if (!role || typeof role.id !== 'string' || !role.id.trim() || role.id !== role.id.trim() || ids.has(role.id)
        || typeof role.name !== 'string' || !role.name.trim() || typeof role.preset !== 'boolean'
        || !Array.isArray(role.permissions) || !role.permissions.every((key: unknown) => typeof key === 'string')) return false
    ids.add(role.id); return true
  })
}
async function load() {
  const owner = authority, sequence = ++readSequence
  const current = () => !disposed && authority === owner && readSequence === sequence
  error.value = ''
  if (!businessReady.value || connection.revalidating) return
  try {
    if (props.audit) {
      const rows = await api<Audit[]>('/api/audit')
      if (current()) audits.value = rows
    }
    else {
      const values = await api<unknown>('/api/roles')
      if (!current()) return
      if (!validRoles(values) || values.roles.length === 0) throw new Error(rolesUnavailable)
      let rows: Account[] = []
      if (props.canAccounts) {
        rows = await api<Account[]>('/api/accounts')
        if (!current()) return
      }
      roles.value = values.roles; permissions.value = values.permissions; rolesReady.value = true
      accounts.value = rows; accountsLoaded.value = props.canAccounts
    }
  } catch (err) {
    if (!current()) return
    roles.value = []; permissions.value = {}; rolesReady.value = false
    accounts.value = []; accountsLoaded.value = false; audits.value = []
    error.value = errorText(err)
  }
}
onMounted(load)
watch(() => [props.audit, props.canAccounts, props.canRoles, props.currentUserId,
  connection.generation, connection.auth, connection.locked], () => {
  authority += 1; readSequence += 1; saving = undefined; busy.value = false; closeEditor()
  accounts.value = []; accountsLoaded.value = false; roles.value = []; rolesReady.value = false
  audits.value = []; permissions.value = {}; resetAccountFilters()
  void load()
}, { flush: 'sync' })
onBeforeUnmount(() => { disposed = true; authority += 1; readSequence += 1; saving = undefined; clearAccountDraft() })

function filterAccounts() {
  Object.assign(appliedAccountFilters, accountFilters, { username: accountFilters.username.trim().toLowerCase() })
}
function resetAccountFilters() {
  Object.assign(accountFilters, { username: '', role_id: '', state: '' })
  filterAccounts()
}
function editAccount(row?: Account) {
  if (!canCreateAccount.value) { error.value = rolesUnavailable; return }
  editorSequence += 1
  const defaultRole = roles.value.find(role => role.id === 'officer') ?? roles.value.find(role => role.id === 'operator') ?? roles.value[0]
  Object.assign(accountForm, row ?? { id: '', username: '', role_id: defaultRole.id, enabled: true })
  accountForm.password = ''
  error.value = ''
  mode.value = 'account'
}
function editRole(row?: Role) {
  if (!canEditRoles.value || row?.preset) { error.value = '当前角色为固定预置角色，不能在这里新建或修改。'; return }
  editorSequence += 1
  Object.assign(roleForm, row ? { id: row.id, name: row.name, permissions: [...row.permissions] }
    : { id: '', name: '', permissions: [] })
  error.value = ''
  mode.value = 'role'
}
async function save() {
  if (busy.value || disposed || !mode.value) return
  if (!businessReady.value || connection.revalidating) { error.value = '业务服务或当前权限尚未核验，请重新检测后再操作。'; return }
  if (mode.value === 'account' && (!props.canAccounts || !rolesReady.value || !roles.value.some(role => role.id === accountForm.role_id))) {
    error.value = !props.canAccounts ? '当前账号没有管理账号的权限。' : rolesUnavailable
    return
  }
  if (mode.value === 'role' && (!canEditRoles.value || roles.value.find(role => role.id === roleForm.id)?.preset)) {
    error.value = '当前角色为固定预置角色，不能在这里新建或修改。'
    return
  }
  if (editingSelf.value && !accountForm.enabled) {
    error.value = '不能停用当前登录账号'
    return
  }
  if (editingSelf.value && accountForm.password) {
    error.value = '不能在这里重置自己的密码'
    return
  }
  const flight = { authority, editor: editorSequence, mode: mode.value, id: mode.value === 'account' ? accountForm.id : roleForm.id }
  saving = flight
  const ownsAuthority = () => !disposed && flight.authority === authority && saving === flight
  const ownsEditor = () => ownsAuthority() && flight.editor === editorSequence && mode.value === flight.mode
    && (mode.value === 'account' ? accountForm.id : roleForm.id) === flight.id
  busy.value = true
  error.value = ''
  try {
    if (mode.value === 'account') {
      const { id, password, ...rest } = accountForm
      await api('/api/accounts' + (id ? '/' + id : ''), json(id ? 'PUT' : 'POST', {
        ...rest, ...(password ? { password } : {}),
      }))
    } else {
      const { id, ...rest } = roleForm
      await api('/api/roles' + (id ? '/' + id : ''), json(id ? 'PUT' : 'POST', rest))
    }
    if (!ownsAuthority()) return
    if (ownsEditor()) closeEditor()
    await load()
  } catch (err) { if (ownsEditor()) error.value = errorText(err) }
  finally { if (saving === flight) { saving = undefined; busy.value = false } }
}
</script>

<template>
  <div class="page-head"><div><h1>{{ audit ? '审计日志' : '账号与权限' }}</h1>
    <p>{{ audit ? '查看账号、档案、告警与智能体的操作记录。' : fixedRoles ? '当前服务使用固定预置角色；为账号分配服务实际提供的角色。' : canRoles ? '为账号分配角色，并为自定义角色选择功能权限。' : '为账号分配服务实际提供的角色；角色维护需单独授权。' }}</p></div>
    <button v-if="audit" type="button" class="button" @click="load">刷新日志</button>
  </div>
  <p v-if="error && !mode" class="feedback error" role="alert">{{ error }}</p>
  <section v-if="audit" class="card">
    <div class="section-head"><div class="section-title"><ClipboardList :size="18" /><h2>最近操作</h2></div></div>
    <div v-if="!audits.length" class="empty"><ClipboardList :size="28" /><span>暂无审计记录</span></div>
    <div v-else class="table-scroll"><table><thead><tr><th>时间</th><th>操作者</th><th>操作</th><th>对象编号</th></tr></thead>
      <tbody><tr v-for="row in audits" :key="row.id"><td>{{ formatTime(row.created_at) }}</td><td>{{ row.actor }}</td>
        <td>{{ auditLabels[row.action] ?? row.action }}</td><td class="mono dim">{{ row.target }}</td></tr></tbody></table></div>
  </section>
  <div v-else class="settings-stack">
    <section v-if="canAccounts" class="card">
      <div class="section-head"><div class="section-title"><UsersRound :size="18" /><h2>账号</h2></div>
        <button class="button primary" type="button" :disabled="!canCreateAccount" @click="editAccount()"><Plus :size="16" />新建账号</button></div>
      <p v-if="!rolesReady" class="dim" role="status">{{ rolesUnavailable }}</p>
      <form class="filters" role="search" aria-label="筛选账号" @submit.prevent="filterAccounts">
        <label>用户名关键字<input v-model="accountFilters.username" type="search" maxlength="48" placeholder="按用户名搜索" /></label>
        <label>角色筛选<select v-model="accountFilters.role_id" aria-label="角色筛选"><option value="">全部角色</option>
          <option v-for="role in roles" :key="role.id" :value="role.id">{{ role.name }}</option></select></label>
        <label>启用状态<select v-model="accountFilters.state" aria-label="启用状态"><option value="">全部状态</option>
          <option value="enabled">启用</option><option value="disabled">停用</option></select></label>
        <button class="button primary" type="submit">筛选</button>
        <button class="button" type="button" @click="resetAccountFilters">重置筛选</button>
      </form>
      <p v-if="accountsLoaded" class="dim" role="status">显示 {{ filteredAccounts.length }} / {{ accounts.length }} 个账号</p>
      <div v-if="accountsLoaded && !filteredAccounts.length" class="empty">暂无符合筛选条件的账号</div>
      <div v-else class="table-scroll"><table><thead><tr><th>账号 ID</th><th>用户名</th><th>角色</th><th>状态</th><th>操作</th></tr></thead>
        <tbody><tr v-for="row in filteredAccounts" :key="row.id"><td class="mono">{{ row.id }}</td>
          <td><strong>{{ row.username }}</strong><span v-if="row.id === currentUserId" class="secondary">当前账号</span></td>
          <td>{{ roles.find(role => role.id === row.role_id)?.name }}</td><td><span class="status-tag" :class="row.enabled ? 'good' : 'muted'">{{ row.enabled ? '启用' : '停用' }}</span></td>
          <td><button class="text-button" type="button" :disabled="!canCreateAccount" @click="editAccount(row)">编辑</button></td></tr></tbody></table></div>
    </section>
    <section class="card">
      <div class="section-head"><div class="section-title"><ShieldCheck :size="18" /><h2>角色权限</h2></div>
        <button v-if="canEditRoles" class="button primary" type="button" @click="editRole()"><Plus :size="16" />新建角色</button></div>
      <p v-if="fixedRoles" class="dim">固定预置角色由服务提供，本页不新建或修改这些角色。</p>
      <div class="table-scroll"><table><thead><tr><th>角色</th><th>功能权限</th><th>操作</th></tr></thead>
        <tbody><tr v-for="row in roles" :key="row.id"><td><strong>{{ row.name }}</strong><span v-if="row.preset" class="secondary">预置</span></td>
          <td><div class="permission-chips"><span v-for="permission in row.permissions" :key="permission">{{ permissions[permission] }}</span><span v-if="!row.permissions.length">无已分配权限</span></div></td>
          <td><button v-if="!row.preset && canRoles" class="text-button" type="button" @click="editRole(row)">编辑</button></td></tr></tbody></table></div>
    </section>
  </div>
  <div v-if="mode" class="modal-overlay" @click.self="closeEditor">
    <form class="modal card" @submit.prevent="save">
      <div class="section-head"><h2>{{ mode === 'account' ? (accountForm.id ? '编辑账号' : '新建账号') : (roleForm.id ? '编辑角色' : '新建角色') }}</h2>
        <button class="icon-button" type="button" title="关闭" @click="closeEditor"><X :size="19" /></button></div>
      <div class="modal-body">
        <template v-if="mode === 'account'">
          <label>用户名<input v-model.trim="accountForm.username" :disabled="!!accountForm.id" minlength="2" maxlength="48" required /></label>
          <label>密码<input v-model="accountForm.password" type="password" autocomplete="new-password" minlength="10" maxlength="128"
            :disabled="editingSelf" :aria-describedby="editingSelf ? 'current-account-help' : undefined"
            :required="!accountForm.id" :placeholder="accountForm.id ? '留空则保留当前密码' : '至少 10 个字符'" /></label>
          <label>角色<select v-model="accountForm.role_id" required><option v-for="role in roles" :key="role.id" :value="role.id">{{ role.name }}</option></select></label>
          <label class="check"><input v-model="accountForm.enabled" type="checkbox" :disabled="editingSelf"
            :aria-describedby="editingSelf ? 'current-account-help' : undefined" />启用账号</label>
          <p v-if="editingSelf" id="current-account-help" class="dim" role="note">不能在这里停用当前登录账号或重置自己的密码；其他资料仍按权限管理。</p>
        </template>
        <template v-else>
          <label>角色名称<input v-model.trim="roleForm.name" maxlength="32" required /></label>
          <div class="permission-checks">
            <label v-for="(label, key) in permissions" :key="key" class="check">
              <input v-model="roleForm.permissions" type="checkbox" :value="key" />{{ label }}</label></div>
        </template>
        <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
        <button class="button primary" :disabled="busy || (mode === 'account' ? !canCreateAccount : !canEditRoles)">保存</button>
      </div>
    </form>
  </div>
</template>
