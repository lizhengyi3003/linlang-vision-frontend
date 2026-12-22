<script setup lang="ts">
import type { HomeEntryState } from './homeTypes'

withDefaults(defineProps<{
  title: string
  state?: Exclude<HomeEntryState, 'available'>
  reason?: string
}>(), { state: 'unsupported', reason: '' })
const emit = defineEmits<{ back: [] }>()
const labels = {
  unsupported: '尚未接入', blocked: '合同待确认', forbidden: '当前账号无权限',
  unavailable: '服务暂不可用', unverified: '登录或会话权限尚未确认',
}
const reasons = {
  unsupported: '该功能尚未接入真实业务，不能在此开始任务。',
  blocked: '该功能仍有数据或业务语义合同待确认。',
  forbidden: '请联系管理员核对所需权限；页面入口不授予业务权限。',
  unavailable: '请先检测服务状态，恢复后重新核验会话权限。',
  unverified: '请先完成登录与权限核验。',
}
</script>

<template>
  <section class="card feature-unavailable" :data-feature-state="state" aria-labelledby="feature-title">
    <h1 id="feature-title">{{ title || '业务功能' }}</h1>
    <p class="feature-state" role="status">{{ labels[state] }}</p>
    <p>{{ reason || reasons[state] }}</p>
    <p v-if="state === 'unsupported' || state === 'blocked'" class="feature-note">此页仅说明当前能力边界，不代表该业务已经开放。</p>
    <div><button class="button" type="button" @click="emit('back')">返回业务首页</button></div>
  </section>
</template>

<style scoped>
.feature-unavailable { display: grid; gap: 16px; padding: clamp(20px, 4vw, 36px); }
.feature-state { color: var(--amber); font-weight: 650; }
.feature-note { color: var(--muted); font-size: 12px; }
</style>
