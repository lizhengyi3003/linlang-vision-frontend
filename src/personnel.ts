import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, businessReady, connection, errorText } from './api'
import type { PersonnelDictionaries, PersonnelInput, PersonnelKind, PersonnelTerm, RecognitionMode, SubjectRecord } from './api'

export const personnelKinds: PersonnelKind[] = ['person_type', 'department', 'position', 'tag']
export const personnelLabels: Record<PersonnelKind, string> = { person_type: '人员类型', department: '部门 / 小组', position: '岗位', tag: '标签' }
export const emptyPersonnel = (): PersonnelInput => ({ external_code: null, person_type_id: null, department_id: null, position_id: null, tag_ids: [] })
export interface SubjectDraft {
  code: string; label: string; notes: string; enabled: boolean; mode: RecognitionMode
  personnel: PersonnelInput; originalPersonnel: PersonnelInput; clearPersonnel: boolean
}
function copyPersonnel(value: PersonnelInput | null | undefined): PersonnelInput {
  if (value == null) return emptyPersonnel()
  const result = emptyPersonnel()
  for (const key of ['external_code', 'person_type_id', 'department_id', 'position_id'] as const) {
    if (value[key] != null && typeof value[key] !== 'string') throw new Error('人员分类响应格式无效，已阻止编辑以保留原分类')
    result[key] = value[key] ?? null
  }
  if (!Array.isArray(value.tag_ids) || value.tag_ids.some(id => typeof id !== 'string')) throw new Error('人员标签响应格式无效，已阻止编辑以保留原分类')
  result.tag_ids = [...value.tag_ids]
  return result
}
export function newSubjectDraft(item?: SubjectRecord, mode: RecognitionMode = 'face'): SubjectDraft {
  return { code: item?.code ?? '', label: item?.label ?? '', notes: item?.notes ?? '', enabled: item?.enabled ?? true,
    mode: item?.mode ?? mode, personnel: copyPersonnel(item?.personnel), originalPersonnel: copyPersonnel(item?.personnel), clearPersonnel: false }
}
export function hasPersonnel(value: PersonnelInput) {
  return !!(value.external_code?.trim() || value.person_type_id || value.department_id || value.position_id || value.tag_ids.length)
}
export function needsPersonnelClear(form: SubjectDraft) {
  return form.mode === 'object' && (hasPersonnel(form.personnel) || hasPersonnel(form.originalPersonnel))
}
export function subjectPayload(form: SubjectDraft, editing: boolean, dictionariesReady: boolean) {
  const label = form.label.trim()
  if (!label || label.length > 80) throw new Error('请填写 1–80 字符的姓名或显示名')
  if (form.notes.length > 2000) throw new Error('备注不能超过 2000 字符')
  if ((form.mode === 'face' || hasPersonnel(form.originalPersonnel) || hasPersonnel(form.personnel)) && !dictionariesReady) {
    throw new Error('分类字典尚未成功读取，已暂停保存以保护原分类；请重新加载字典')
  }
  if (needsPersonnelClear(form) && !form.clearPersonnel) throw new Error('切换为物体档案前，请明确确认清空人员分类和参考工号')
  const personnel = copyPersonnel(form.personnel)
  personnel.external_code = personnel.external_code?.trim() || null
  if ((personnel.external_code?.length ?? 0) > 80) throw new Error('工号 / 外部编号不能超过 80 字符')
  if (personnel.tag_ids.length > 20 || new Set(personnel.tag_ids).size !== personnel.tag_ids.length) throw new Error('最多选择 20 个不同标签')
  const payload: { label: string; notes: string; enabled: boolean; mode: RecognitionMode; code?: string; personnel: PersonnelInput | null } = {
    label, notes: form.notes, enabled: form.enabled, mode: form.mode, personnel: form.mode === 'object' || form.clearPersonnel ? null : personnel,
  }
  const code = form.code.trim()
  if (!editing && code) {
    if (code.length > 32 || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(code)) throw new Error('自定义编号须为 32 字符以内的英数字、下划线或短横线，且以英数字开头')
    payload.code = code
  }
  return payload
}
export function termLabel(term: PersonnelTerm, terms: PersonnelTerm[]) {
  const names = [term.name], seen = new Set([term.id])
  let parent = term.parent_id
  while (parent && !seen.has(parent)) {
    seen.add(parent)
    const item = terms.find(value => value.id === parent)
    if (!item) break
    names.unshift(item.name); parent = item.parent_id
  }
  return names.join(' / ') + (!term.enabled ? '（已停用）' : !term.selectable ? '（上级已停用）' : '')
}
export function parseDictionaries(value: unknown): PersonnelDictionaries {
  if (!value || typeof value !== 'object') throw new Error('分类字典响应格式无效')
  const source = value as Record<string, unknown>, result = {} as PersonnelDictionaries, ids = new Set<string>()
  for (const kind of personnelKinds) {
    const items = source[kind]
    if (!Array.isArray(items)) throw new Error('分类字典响应不完整，已保留上次数据')
    result[kind] = items.map((item: unknown) => {
      if (!item || typeof item !== 'object') throw new Error('分类项响应格式无效')
      const term = item as PersonnelTerm
      if (typeof term.id !== 'string' || !term.id || term.id.length > 64 || ids.has(term.id) || term.kind !== kind
        || typeof term.name !== 'string' || !term.name || typeof term.enabled !== 'boolean' || typeof term.selectable !== 'boolean'
        || !(term.parent_id === null || typeof term.parent_id === 'string')) throw new Error('分类项响应格式无效，已保留原分类')
      ids.add(term.id)
      return { ...term }
    })
  }
  return result
}
export function usePersonnelDictionaries(enabled: () => boolean = () => true) {
  const data = ref<PersonnelDictionaries | null>(null), stale = ref(true), loading = ref(false), error = ref('')
  let generation = 0, controller: AbortController | undefined, pending: Promise<void> | undefined
  const ready = computed(() => !!data.value && !stale.value && businessReady.value && !connection.revalidating && enabled())
  function cancel() { generation += 1; controller?.abort(); controller = undefined; pending = undefined; loading.value = false; stale.value = true }
  function load(force = false): Promise<void> {
    if (!enabled() || !businessReady.value || connection.revalidating || !connection.visible) return Promise.resolve()
    if (pending && !force) return pending
    if (force) cancel()
    const run = ++generation
    controller = new AbortController(); const signal = controller.signal
    loading.value = true; stale.value = true; error.value = ''
    pending = (async () => {
      try {
        const result = parseDictionaries(await api<unknown>('/api/personnel/dictionaries', { signal }))
        if (run !== generation || signal.aborted) return
        data.value = result; stale.value = false
      } catch (err) { if (run === generation && !signal.aborted) error.value = errorText(err) || '分类字典暂不可用' }
      finally { if (run === generation) { loading.value = false; pending = undefined } }
    })()
    return pending
  }
  watch(() => [businessReady.value, connection.generation, connection.refreshVersion, connection.visible, enabled()], () => { cancel(); void load() }, { flush: 'sync' })
  onMounted(() => { void load() })
  onBeforeUnmount(cancel)
  return { data, stale, loading, error, ready, load }
}
export interface SubjectFilters { q: string; mode: '' | RecognitionMode; person_type_id: string; department_id: string; position_id: string; tag_ids: string[]; unclassified: '' | 'true' | 'false'; include_subdepartments: boolean }
export const emptySubjectFilters = (): SubjectFilters => ({ q: '', mode: '', person_type_id: '', department_id: '', position_id: '', tag_ids: [], unclassified: '', include_subdepartments: false })
export function subjectQuery(filters: SubjectFilters) {
  const query = new URLSearchParams(), q = filters.q.trim()
  if (q.length > 80) throw new Error('搜索条件不能超过 80 字符')
  if (q) query.set('q', q)
  for (const key of ['mode', 'person_type_id', 'department_id', 'position_id', 'unclassified'] as const) if (filters[key]) query.set(key, filters[key])
  if (filters.department_id && filters.include_subdepartments) query.set('include_subdepartments', 'true')
  if (filters.tag_ids.length > 20) throw new Error('最多筛选 20 个标签')
  for (const id of new Set(filters.tag_ids)) query.append('tag_id', id)
  return query.toString()
}
