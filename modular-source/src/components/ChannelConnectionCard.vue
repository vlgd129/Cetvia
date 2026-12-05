<script setup lang="ts">
import { computed, ref } from 'vue'
import { cetvia, type ChannelConnectionAction, type ChannelConnectionResult } from '@/cetvia'
import { qqEnabled } from '@/stores/qqIntegration'
import AppCard from './AppCard.vue'

const pending = ref<ChannelConnectionAction>()
const result = ref<ChannelConnectionResult>()
const error = ref('')
const openingDsh = ref(false)
const launchResult = ref<{ ok: boolean; message: string }>()
const pendingLabels: Record<ChannelConnectionAction, string> = {
  check: '正在检查 DSH 通道…',
  connect: '正在连接并修复 DSH 通道…',
  pair: '正在检查本机配对…',
}
const stateLabels = { ok: '正常', attention: '待处理', error: '异常', skipped: '未检查' }
const expires = computed(() => {
  const timestamp = result.value?.expiresAt
  if (!timestamp || !Number.isFinite(timestamp)) return ''
  return new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
})

async function run(action: ChannelConnectionAction) {
  if (!cetvia?.channelConnection || pending.value) return
  pending.value = action
  result.value = undefined
  launchResult.value = undefined
  error.value = ''
  try {
    result.value = await cetvia.channelConnection(action)
  } catch {
    error.value = 'Cetvia 未能读取本机通道状态。请点「一键自检」重试。'
  } finally {
    pending.value = undefined
  }
}
async function openDsh() {
  if (!cetvia?.openDsh || openingDsh.value) return
  openingDsh.value = true
  launchResult.value = undefined
  try {
    launchResult.value = await cetvia.openDsh()
  } catch {
    launchResult.value = { ok: false, message: '未能打开 DSH，请重试。' }
  } finally {
    openingDsh.value = false
  }
}
</script>

<template>
  <AppCard v-if="cetvia?.channelConnection || cetvia?.openDsh" class="connection-card" title="DSH通道"
    :hint="cetvia.channelConnection ? (qqEnabled ? '检查 QQ 网关、桥接和 DSH 会话授权。' : '检查桥接和 DSH 会话授权。') : undefined">
    <div class="controls">
      <button v-if="cetvia.openDsh" type="button" :disabled="openingDsh" @click="openDsh">
        {{ openingDsh ? '正在打开…' : '打开 DSH' }}
      </button>
      <template v-if="cetvia.channelConnection">
        <button class="primary" type="button" :disabled="!!pending" @click="run('connect')">连接并修复</button>
        <button type="button" :disabled="!!pending" @click="run('check')">一键自检</button>
        <button class="pair" type="button" :disabled="!!pending" @click="run('pair')">重新配对</button>
      </template>
    </div>
    <p v-if="launchResult" :class="launchResult.ok ? 'summary' : 'failure'" :role="launchResult.ok ? 'status' : 'alert'">{{ launchResult.message }}</p>
    <p v-if="pending || result" class="summary" role="status">
      {{ pending ? pendingLabels[pending] : result?.summary }}
    </p>
    <p v-if="error" class="failure" role="alert">{{ error }}</p>
    <template v-if="result">
      <div v-if="result.needsApproval" class="approval">
        <template v-if="result.approvalKind === 'scope'">
          <b>调整授权会话</b>
          <p>如需连接其他会话，请打开 DSH「设置 → Cetvia 本机配对 → 调整授权会话」，勾选后点「保存授权会话」。再回到这里点「连接并修复」。</p>
        </template>
        <template v-else-if="result.fingerprint">
          <b>等待 DSH 授权</b>
          <p>打开 DSH「设置 → Cetvia 本机配对」，核对下方指纹，选择要连接的会话并点「允许」。然后回到这里点「连接并修复」。</p>
          <p>设备指纹 <code>{{ result.fingerprint }}</code></p>
          <p v-if="expires">请求有效至 {{ expires }}，过期后可点「重新配对」。</p>
        </template>
        <p v-else>点「重新配对」获取设备指纹，再到 DSH 选择要授权的会话。</p>
      </div>
      <ul v-if="result.checks.length" class="checks" aria-label="通道检查结果">
        <li v-for="item in result.checks" :key="item.id">
          <strong>{{ item.label }}</strong>
          <span class="state" :data-state="item.state">{{ stateLabels[item.state] }}</span>
          <span class="detail">{{ item.detail }}</span>
        </li>
      </ul>
      <ul v-if="result.actions?.length" class="steps" aria-label="连接处理记录">
        <li v-for="(step, index) in result.actions" :key="index">{{ step }}</li>
      </ul>
    </template>
  </AppCard>
</template>

<style scoped>
.connection-card { margin: 0 0 16px; color: var(--wc-ink); }
.controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; }
.controls button {
  padding: 7px 14px;
  min-height: 34px;
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-sm);
  background: var(--wc-warm);
  color: var(--wc-ink);
  font: inherit;
  font-size: var(--wc-font-md);
  cursor: pointer;
}
.controls button:hover:enabled { border-color: var(--wc-focus); }
.controls .primary { background: var(--wc-action); border-color: transparent; color: var(--wc-action-ink); font-weight: 600; }
.controls .pair { background: transparent; }
.controls button:disabled { opacity: .6; cursor: wait; }
.summary, .failure { margin: 12px 0 0; font-size: var(--wc-font-md); }
.failure { color: var(--wc-warn); }
.approval { margin-top: 12px; border-left: 2px solid var(--wc-warn); padding-left: 12px; font-size: var(--wc-font-md); }
.approval p { margin: 4px 0; line-height: 1.6; }
.approval code { overflow-wrap: anywhere; user-select: all; }
.checks { margin: 12px 0 0; padding: 0; list-style: none; font-size: var(--wc-font-md); }
.checks li { display: grid; grid-template-columns: minmax(9em, auto) 4em 1fr; align-items: baseline; gap: 6px 16px; padding: 8px 0; border-top: 1px solid var(--wc-line); }
.state { color: var(--wc-muted); font-size: var(--wc-font-sm); }
.state[data-state="ok"] { color: var(--wc-ok); }
.state[data-state="attention"] { color: var(--wc-warn); }
.state[data-state="error"] { color: var(--wc-danger); }
.detail, .steps { color: var(--wc-ink-2); overflow-wrap: anywhere; }
.steps { margin: 10px 0 0; padding-left: 1.4em; font-size: var(--wc-font-sm); }
@media (max-width: 700px) {
  .checks li { grid-template-columns: 1fr auto; }
  .detail { grid-column: 1 / -1; }
}
</style>
