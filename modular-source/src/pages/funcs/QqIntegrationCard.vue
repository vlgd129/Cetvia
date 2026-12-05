<script setup lang="ts">
import { onActivated } from 'vue'
import AppToggle from '@/components/AppToggle.vue'
import { loadQqIntegration, qqBusy, qqEnabled, qqError, qqReady, setQqIntegration } from '@/stores/qqIntegration'

onActivated(() => { void loadQqIntegration(true) })
</script>

<template>
  <section class="integration" aria-labelledby="qq-tool-title">
    <header>
      <div>
        <h2 id="qq-tool-title">QQ 接入</h2>
        <p>通过 OneBot 将伙伴连接到 QQ。SnowLuma 是 SnowLumaDevs 独立开发的闭源软件，使用时需自行安装。</p>
      </div>
      <div class="switch">
        <span role="status">{{ qqBusy ? '处理中…' : !qqReady ? '状态未知' : qqEnabled ? '已开启' : '已关闭' }}</span>
        <AppToggle aria-label="启用 QQ 接入" :model-value="qqEnabled" :disabled="!qqReady || qqBusy" @update:model-value="setQqIntegration" />
      </div>
    </header>
    <div v-if="qqError" class="error" role="alert">{{ qqError }} <button type="button" :disabled="qqBusy" @click="loadQqIntegration(true)">重新读取</button></div>
    <nav v-if="qqEnabled" aria-label="QQ 接入管理">
      <router-link to="/qq">QQ 连接</router-link>
      <router-link to="/snowluma">SnowLuma 管理</router-link>
      <router-link to="/accounts">账号与白名单</router-link>
    </nav>
  </section>
</template>

<style scoped>
.integration { margin-bottom: 24px; padding: 14px clamp(14px, 2cqi, 22px); border: 1px solid var(--wc-line); border-radius: var(--wc-radius-lg); background: var(--wc-panel); backdrop-filter: var(--wc-glass-filter); text-shadow: var(--wc-text-shadow); }
header, .switch, nav { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
header { justify-content: space-between; }
header > div:first-child { flex: 1 1 270px; min-width: 0; }
.switch { flex: 0 0 auto; gap: 9px; }
h2 { margin: 0; color: var(--wc-ink); font-size: 15px; }
p, .switch span { margin: 3px 0 0; color: var(--wc-muted); font-size: 12px; }
nav, .error { margin-top: 12px; font-size: 13px; }
nav a { color: var(--wc-ink); text-underline-offset: 3px; }
.error { color: var(--wc-warn); }
.error button { cursor: pointer; font: inherit; }
</style>
