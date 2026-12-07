<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ version?: string | null; management?: boolean }>(), { version: null, management: false })
const packageVersion = computed(() => {
  if (typeof props.version !== 'string') return null
  const value = props.version.trim().replace(/^v/, '')
  return value.length <= 64 && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value) ? value : null
})
</script>

<template>
  <footer class="system-footer" aria-label="系统说明">
    <div><strong>临澜港 · 视觉分析台</strong><span>海关缉私嫌疑人筛查综合系统</span></div>
    <div><span>{{ packageVersion ? '应用包版本 v' + packageVersion : '应用包版本未标识' }}</span><span>账号授权访问</span>
      <span v-if="management">管理操作按已实现范围留痕</span>
    </div>
  </footer>
</template>

<style scoped>
.system-footer { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 10px 24px; padding: 18px 0; margin-top: 18px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
.system-footer div { display: flex; flex-wrap: wrap; gap: 8px 18px; }
.system-footer strong { font-weight: 600; }
.system-footer span { overflow-wrap: anywhere; }
</style>
