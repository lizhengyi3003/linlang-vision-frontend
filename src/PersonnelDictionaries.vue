<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { api, businessReady, connection, ensureAvailable, errorText, json, RequestScope } from './api'
import type { PersonnelDictionaries, PersonnelKind, PersonnelTerm } from './api'
import { personnelKinds, personnelLabels, termLabel } from './personnel'

const props = defineProps<{ dictionaries: PersonnelDictionaries | null; ready: boolean; canManage: boolean }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const kind = ref<PersonnelKind>('person_type'), editing = ref(''), busy = ref(false), error = ref(''), message = ref('')
const form = reactive({ name: '', enabled: true, parent_id: '' })
const scope = new RequestScope()
let generation = 0
const items = computed(() => props.dictionaries?.[kind.value] ?? [])
const writable = computed(() => props.canManage && props.ready && businessReady.value && !connection.revalidating)
const parents = computed(() => (props.dictionaries?.department ?? []).filter(term => {
  const seen = new Set<string>(); let id: string | null = term.id
  while (id && !seen.has(id)) { if (id === editing.value) return false; seen.add(id); id = props.dictionaries?.department.find(item => item.id === id)?.parent_id ?? null }
  return true
}))
function reset() { generation += 1; editing.value = ''; Object.assign(form, { name: '', enabled: true, parent_id: '' }); error.value = ''; message.value = '' }
function edit(term: PersonnelTerm) { reset(); editing.value = term.id; Object.assign(form, { name: term.name, enabled: term.enabled, parent_id: term.parent_id ?? '' }) }
async function save() {
  if (busy.value) return
  if (!props.canManage) { error.value = '没有分类维护权限'; return }
  if (!ensureAvailable() || !props.ready) { error.value = '分类字典尚未确认，请先重新加载'; return }
  const name = form.name.trim()
  if (!name || name.length > 80 || /\p{C}/u.test(name)) { error.value = '分类名称须为 1–80 字符且不能包含控制字符'; return }
  const run = generation, targetKind = kind.value, target = editing.value
  busy.value = true; error.value = ''; message.value = ''
  try {
    await api('/api/personnel/dictionaries/' + targetKind + (target ? '/' + encodeURIComponent(target) : ''), {
      ...json(target ? 'PUT' : 'POST', { name, enabled: form.enabled, parent_id: targetKind === 'department' ? form.parent_id || null : null }), signal: scope.signal,
    })
    if (scope.signal.aborted) return
    emit('changed')
    if (run === generation) { reset(); message.value = '分类已保存；正在刷新字典。停用不会改写已有档案。' }
  } catch (err) { if (run === generation && !scope.signal.aborted) error.value = errorText(err) }
  finally { if (!scope.signal.aborted) busy.value = false }
}
async function remove(term: PersonnelTerm) {
  if (busy.value) return
  if (!props.canManage) { error.value = '没有分类维护权限'; return }
  if (!ensureAvailable() || !props.ready) { error.value = '分类字典尚未确认，请先重新加载'; return }
  if (!window.confirm(`删除分类“${term.name}”？有档案或子部门引用时不能删除，请改为停用。`)) return
  const run = generation
  busy.value = true; error.value = ''; message.value = ''
  try {
    await api('/api/personnel/dictionaries/' + kind.value + '/' + encodeURIComponent(term.id), { method: 'DELETE', signal: scope.signal })
    if (scope.signal.aborted) return
    emit('changed')
    if (run === generation) { reset(); message.value = '未引用分类已删除，正在刷新字典。' }
  } catch (err) { if (run === generation && !scope.signal.aborted) error.value = errorText(err) }
  finally { if (!scope.signal.aborted) busy.value = false }
}
watch(kind, reset)
watch(() => [props.canManage, businessReady.value], () => { if (!props.canManage || !businessReady.value) { generation += 1; scope.cancel(); emit('close') } }, { flush: 'sync' })
onBeforeUnmount(() => { generation += 1; scope.cancel() })
</script>

<template>
  <div class="modal-overlay" @click.self="busy || emit('close')">
    <section class="card modal dictionary-modal" role="dialog" aria-modal="true" aria-labelledby="dictionary-title">
      <div class="section-head"><h2 id="dictionary-title">档案分类字典</h2><button class="button" type="button" :disabled="busy" @click="emit('close')">关闭</button></div>
      <div class="modal-body">
        <p class="dim">仅具备档案读取、档案写入及账号管理三项权限的账号可维护；岗位分类不授予账号权限。</p>
        <p v-if="!canManage" class="feedback error" role="alert">没有分类维护权限。</p>
        <p v-if="!ready" class="feedback" role="status">字典尚未确认，维护操作已暂停；请关闭后重新加载字典。</p>
        <label>分类维度<select v-model="kind" :disabled="busy" aria-label="分类维度"><option v-for="key in personnelKinds" :key="key" :value="key">{{ personnelLabels[key] }}</option></select></label>
        <div class="dictionary-list">
          <p v-if="!items.length" class="dim">{{ ready ? '此维度暂无分类项' : '分类项待加载' }}</p>
          <div v-for="term in items" :key="term.id" class="dictionary-item">
            <span><b>{{ termLabel(term, dictionaries?.[kind] ?? []) }}</b><small class="dim">{{ term.id }}</small></span>
            <button class="button" type="button" :disabled="busy || !writable" @click="edit(term)">编辑 / 启停</button>
            <button class="button danger-button" type="button" :disabled="busy || !writable" @click="remove(term)">删除</button>
          </div>
        </div>
        <form class="dictionary-form" @submit.prevent="save">
          <h3>{{ editing ? '编辑分类项' : '新增分类项' }}</h3>
          <label>分类名称<input v-model="form.name" required maxlength="80" :disabled="busy || !writable" /></label>
          <label v-if="kind === 'department'">上级部门 / 小组<select v-model="form.parent_id" :disabled="busy || !writable"><option value="">无上级（根部门）</option><option v-for="term in parents" :key="term.id" :value="term.id">{{ termLabel(term, dictionaries?.department ?? []) }}</option></select></label>
          <label class="check"><input v-model="form.enabled" type="checkbox" :disabled="busy || !writable" />启用分类项</label>
          <p class="dim">停用后保留旧引用，不能新分配；停用上级部门也会使下级不可新选。</p>
          <div class="actions"><button v-if="editing" class="button" type="button" :disabled="busy" @click="reset">取消编辑</button><button class="button primary" :disabled="busy || !writable">{{ busy ? '保存中…' : '保存分类项' }}</button></div>
        </form>
        <p v-if="error" class="feedback error" role="alert">{{ error }}</p><p v-if="message" class="feedback" role="status">{{ message }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.dictionary-modal { width: min(100%, 760px); }
.dictionary-list { display: grid; gap: 9px; max-height: 260px; overflow: auto; }
.dictionary-item { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; border-bottom: 1px solid #31455a; padding-bottom: 9px; }
.dictionary-item > span { flex: 1 1 220px; display: grid; gap: 4px; overflow-wrap: anywhere; }
.dictionary-form { display: grid; gap: 12px; border-top: 1px solid #31455a; padding-top: 13px; }
</style>
