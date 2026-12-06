<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue'
import { ClipboardList, Plus, ShieldCheck, UsersRound, X } from 'lucide-vue-next'
import { api, errorText, formatTime, json } from './api'

interface Role { id: string; name: string; permissions: string[]; preset: boolean }
interface Account { id: string; username: string; role_id: string; enabled: boolean }
interface Audit { id: string; actor: string; action: string; target: string; created_at: number }
const props = defineProps<{ audit: boolean; canAccounts: boolean; canRoles: boolean }>()
const accounts = ref<Account[]>([])
const roles = ref<Role[]>([])
const permissions = ref<Record<string, string>>({})
const audits = ref<Audit[]>([])
const error = ref('')
const busy = ref(false)
const mode = ref<'account' | 'role' | null>(null)
const accountForm = reactive({ id: '', username: '', password: '', role_id: 'operator', enabled: true })
const roleForm = reactive({ id: '', name: '', permissions: [] as string[] })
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

async function load() {
  error.value = ''
  try {
    if (props.audit) audits.value = await api<Audit[]>('/api/audit')
    else {
      const values = await api<{ roles: Role[]; permissions: Record<string, string> }>('/api/roles')
      roles.value = values.roles
      permissions.value = values.permissions
      if (props.canAccounts) accounts.value = await api<Account[]>('/api/accounts')
    }
  } catch (err) { error.value = errorText(err) }
}
onMounted(load)
watch(() => [props.audit, props.canAccounts, props.canRoles], () => { mode.value = null; void load() })

function editAccount(row?: Account) {
  Object.assign(accountForm, row ?? { id: '', username: '', role_id: 'operator', enabled: true })
  accountForm.password = ''
  error.value = ''
  mode.value = 'account'
}
function editRole(row?: Role) {
  Object.assign(roleForm, row ? { id: row.id, name: row.name, permissions: [...row.permissions] }
    : { id: '', name: '', permissions: [] })
  error.value = ''
  mode.value = 'role'
}
async function save() {
  busy.value = true
  error.value = ''
  try {
    if (mode.value === 'account') {
      const { id, password, ...rest } = accountForm
      await api('/api/accounts' + (id ? '/' + id : ''), json(id ? 'PUT' : 'POST', {
        ...rest, ...(password ? { password } : {}),
      }))
      accountForm.password = ''
    } else {
      const { id, ...rest } = roleForm
      await api('/api/roles' + (id ? '/' + id : ''), json(id ? 'PUT' : 'POST', rest))
    }
    mode.value = null
    await load()
  } catch (err) { error.value = errorText(err) }
  finally { busy.value = false }
}
</script>

<template>
  <div class="page-head"><div><h1>{{ audit ? '审计日志' : '账号与权限' }}</h1>
    <p>{{ audit ? '查看账号、档案、告警与智能体的操作记录。' : '为账号分配角色，并为自定义角色选择功能权限。' }}</p></div>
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
        <button class="button primary" type="button" @click="editAccount()"><Plus :size="16" />新建账号</button></div>
      <div class="table-scroll"><table><thead><tr><th>用户名</th><th>角色</th><th>状态</th><th>操作</th></tr></thead>
        <tbody><tr v-for="row in accounts" :key="row.id"><td><strong>{{ row.username }}</strong></td>
          <td>{{ roles.find(role => role.id === row.role_id)?.name }}</td><td><span class="status-tag" :class="row.enabled ? 'good' : 'muted'">{{ row.enabled ? '启用' : '停用' }}</span></td>
          <td><button class="text-button" type="button" @click="editAccount(row)">编辑</button></td></tr></tbody></table></div>
    </section>
    <section class="card">
      <div class="section-head"><div class="section-title"><ShieldCheck :size="18" /><h2>角色权限</h2></div>
        <button v-if="canRoles" class="button primary" type="button" @click="editRole()"><Plus :size="16" />新建角色</button></div>
      <div class="table-scroll"><table><thead><tr><th>角色</th><th>功能权限</th><th>操作</th></tr></thead>
        <tbody><tr v-for="row in roles" :key="row.id"><td><strong>{{ row.name }}</strong><span v-if="row.preset" class="secondary">预置</span></td>
          <td><div class="permission-chips"><span v-for="permission in row.permissions" :key="permission">{{ permissions[permission] }}</span><span v-if="!row.permissions.length">无已分配权限</span></div></td>
          <td><button v-if="!row.preset && canRoles" class="text-button" type="button" @click="editRole(row)">编辑</button></td></tr></tbody></table></div>
    </section>
  </div>
  <div v-if="mode" class="modal-overlay" @click.self="mode = null">
    <form class="modal card" @submit.prevent="save">
      <div class="section-head"><h2>{{ mode === 'account' ? (accountForm.id ? '编辑账号' : '新建账号') : (roleForm.id ? '编辑角色' : '新建角色') }}</h2>
        <button class="icon-button" type="button" title="关闭" @click="mode = null"><X :size="19" /></button></div>
      <div class="modal-body">
        <template v-if="mode === 'account'">
          <label>用户名<input v-model.trim="accountForm.username" :disabled="!!accountForm.id" minlength="2" maxlength="48" required /></label>
          <label>密码<input v-model="accountForm.password" type="password" autocomplete="new-password" minlength="10" maxlength="128"
            :required="!accountForm.id" :placeholder="accountForm.id ? '留空则保留当前密码' : '至少 10 个字符'" /></label>
          <label>角色<select v-model="accountForm.role_id" required><option v-for="role in roles" :key="role.id" :value="role.id">{{ role.name }}</option></select></label>
          <label class="check"><input v-model="accountForm.enabled" type="checkbox" />启用账号</label>
        </template>
        <template v-else>
          <label>角色名称<input v-model.trim="roleForm.name" maxlength="32" required /></label>
          <div class="permission-checks">
            <label v-for="(label, key) in permissions" :key="key" class="check">
              <input v-model="roleForm.permissions" type="checkbox" :value="key" />{{ label }}</label></div>
        </template>
        <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
        <button class="button primary" :disabled="busy">保存</button>
      </div>
    </form>
  </div>
</template>
