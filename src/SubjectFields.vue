<script setup lang="ts">
import { computed } from 'vue'
import type { PersonnelDictionaries, PersonnelInput, PersonnelKind, PersonnelTerm, RecognitionMode } from './api'
import { hasPersonnel, needsPersonnelClear, personnelLabels, termLabel } from './personnel'
import type { SubjectDraft } from './personnel'

const props = withDefaults(defineProps<{ modelValue: SubjectDraft; creating: boolean; dictionaries: PersonnelDictionaries | null;
  dictionariesReady: boolean; dictionaryError?: string; loading?: boolean; disabled?: boolean; showEnabled?: boolean }>(), { showEnabled: true })
const emit = defineEmits<{ 'update:modelValue': [value: SubjectDraft]; retry: [] }>()
const singles = ['person_type', 'department', 'position'] as const
const idKeys = { person_type: 'person_type_id', department: 'department_id', position: 'position_id' } as const
const classificationDisabled = computed(() => props.disabled || !props.dictionariesReady || props.modelValue.clearPersonnel)
const showClear = computed(() => hasPersonnel(props.modelValue.personnel) || hasPersonnel(props.modelValue.originalPersonnel) || props.modelValue.clearPersonnel)
const text = (event: Event) => (event.target as HTMLInputElement).value
function update<K extends keyof SubjectDraft>(key: K, value: SubjectDraft[K]) { emit('update:modelValue', { ...props.modelValue, [key]: value }) }
function updatePersonnel<K extends keyof PersonnelInput>(key: K, value: PersonnelInput[K]) { update('personnel', { ...props.modelValue.personnel, [key]: value }) }
function originalIds(kind: PersonnelKind): string[] {
  return kind === 'tag' ? props.modelValue.originalPersonnel.tag_ids : [props.modelValue.originalPersonnel[idKeys[kind]] ?? '']
}
function currentIds(kind: PersonnelKind): string[] {
  return kind === 'tag' ? props.modelValue.personnel.tag_ids : [props.modelValue.personnel[idKeys[kind]] ?? '']
}
const unavailableDraftTags = computed(() => currentIds('tag').filter(id => !originalIds('tag').includes(id) && !props.dictionaries?.tag.some(term => term.id === id && term.selectable)))
function terms(kind: PersonnelKind): PersonnelTerm[] {
  const values = [...(props.dictionaries?.[kind] ?? [])]
  for (const id of new Set([...originalIds(kind), ...currentIds(kind)].filter(Boolean))) if (!values.some(term => term.id === id)) {
    values.push({ id, kind, name: originalIds(kind).includes(id) ? '原引用（字典中未找到，请刷新）' : `草稿已选项（${id}，字典中未找到，可取消）`, parent_id: null, enabled: false, selectable: false })
  }
  return values
}
function tagChanged(id: string, event: Event) {
  if (classificationDisabled.value) return
  const selected = new Set(props.modelValue.personnel.tag_ids)
  if ((event.target as HTMLInputElement).checked) {
    if (!selected.has(id) && (selected.size >= 20 || (!originalIds('tag').includes(id) && !props.dictionaries?.tag.some(term => term.id === id && term.selectable)))) return
    selected.add(id)
  } else selected.delete(id)
  updatePersonnel('tag_ids', [...selected])
}
</script>

<template>
  <div class="subject-fields">
    <label>{{ modelValue.mode === 'face' ? '姓名 / 显示名' : '名称 / 显示名' }}
      <input :value="modelValue.label" required maxlength="80" :disabled="disabled" @input="update('label', text($event))" />
    </label>
    <details v-if="creating" class="custom-code">
      <summary>自定义系统编号（可选）</summary>
      <label>系统编号<input :value="modelValue.code" maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9_\-]*" placeholder="留空由系统自动生成" :disabled="disabled" @input="update('code', text($event))" /></label>
    </details>
    <p v-if="creating" class="dim">默认由后台生成稳定系统编号，不需要手写；姓名 / 显示名用于日常查找。</p>
    <label v-else>系统编号<input :value="modelValue.code" readonly aria-readonly="true" class="mono" /></label>
    <label>识别模式<select :value="modelValue.mode" aria-label="识别模式" :disabled="disabled" @change="update('mode', text($event) as RecognitionMode)">
      <option value="face">人脸识别</option><option value="object">物体识别</option>
    </select></label>
    <template v-if="modelValue.mode === 'face'">
      <div v-if="!dictionariesReady" class="feedback" :class="{ error: dictionaryError }" role="alert">
        <p>{{ dictionaryError || (loading ? '正在读取分类字典…' : '分类字典尚未确认') }}。保存已暂停，以保护原分类。</p>
        <button class="text-button" type="button" :disabled="disabled || loading" @click="emit('retry')">重新加载字典</button>
      </div>
      <label>工号 / 外部编号（可选）<input :value="modelValue.personnel.external_code ?? ''" maxlength="80" :disabled="classificationDisabled" placeholder="仅作参考，可重复；不代替系统编号" @input="updatePersonnel('external_code', text($event))" /></label>
      <div class="classification-grid">
        <label v-for="kind in singles" :key="kind">{{ personnelLabels[kind] }}
          <select :value="modelValue.personnel[idKeys[kind]] ?? ''" :aria-label="personnelLabels[kind]" :disabled="classificationDisabled" @change="updatePersonnel(idKeys[kind], text($event) || null)">
            <option value="">未分类</option>
            <option v-for="term in terms(kind)" :key="term.id" :value="term.id" :disabled="!term.selectable && !originalIds(kind).includes(term.id)">{{ termLabel(term, dictionaries?.[kind] ?? []) }}</option>
          </select>
        </label>
      </div>
      <fieldset class="tags" :disabled="classificationDisabled"><legend>标签（最多 20 项）</legend>
        <span v-if="!terms('tag').length" class="dim">暂无标签，可由具备分类维护权限的账号在档案页添加。</span>
        <label v-for="term in terms('tag')" :key="term.id" class="check"><input type="checkbox" :checked="modelValue.personnel.tag_ids.includes(term.id)"
          :disabled="(!term.selectable && !originalIds('tag').includes(term.id) && !modelValue.personnel.tag_ids.includes(term.id)) || (modelValue.personnel.tag_ids.length >= 20 && !modelValue.personnel.tag_ids.includes(term.id))"
          @change="tagChanged(term.id, $event)" />{{ termLabel(term, dictionaries?.tag ?? []) }}</label>
      </fieldset>
      <p v-if="dictionariesReady && unavailableDraftTags.length" class="feedback error" role="alert">草稿中有已停用或已删除的标签，请明确取消不可用项后再保存；系统不会自动移除。</p>
      <p class="dim">人员类型、部门和岗位是独立分类；主管、项目经理等岗位不会授予账号权限。原停用引用可保留，不能新分配。</p>
    </template>
    <p v-else class="dim">物体档案不使用人员分类、岗位或工号。</p>
    <label v-if="showClear" class="check"><input type="checkbox" :checked="modelValue.clearPersonnel" :disabled="disabled" @change="update('clearPersonnel', ($event.target as HTMLInputElement).checked)" />
      {{ needsPersonnelClear(modelValue) ? '我确认切换为物体并清空人员分类、标签及参考工号' : '保存时明确清空人员分类、标签及参考工号' }}
    </label>
    <p v-if="modelValue.clearPersonnel" class="feedback" role="status">保存后清空人员元数据；系统编号、图片、模板和历史告警不因此重编号。</p>
    <p v-if="needsPersonnelClear(modelValue) && !modelValue.clearPersonnel" class="feedback error" role="alert">须明确确认清空人员元数据后，才能保存为物体档案。</p>
    <label>备注<textarea :value="modelValue.notes" rows="3" maxlength="2000" :disabled="disabled" @input="update('notes', text($event))" /></label>
    <label v-if="showEnabled" class="check"><input type="checkbox" :checked="modelValue.enabled" :disabled="disabled" @change="update('enabled', ($event.target as HTMLInputElement).checked)" />启用档案</label>
  </div>
</template>

<style scoped>
.subject-fields { display: grid; gap: 13px; }
.subject-fields label { display: grid; gap: 6px; font-size: 13px; }
.subject-fields .check { display: flex; align-items: center; gap: 7px; }
.classification-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
.tags { border: 1px solid #31455a; border-radius: 8px; padding: 11px; display: flex; flex-wrap: wrap; gap: 12px; min-width: 0; }
.tags legend { font-size: 13px; color: var(--muted); }
.custom-code summary { cursor: pointer; color: var(--muted); font-size: 13px; }
.custom-code label { margin-top: 8px; }
.subject-fields .feedback { margin: 0; }
</style>
