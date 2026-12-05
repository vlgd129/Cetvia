<script setup lang="ts">
import { ref } from 'vue'
import { cetvia } from '@/cetvia'
import { useAuthStore } from '@/stores/auth'
import CetviaWorkspacePage from '@/pages/local/CetviaWorkspacePage.vue'
import BridgeFeatures from './BridgeFeatures.vue'
import ModuleAbilities from './ModuleAbilities.vue'
import ModuleRegistry from './ModuleRegistry.vue'
import QqIntegrationCard from './QqIntegrationCard.vue'
import { managesQqIntegration } from '@/stores/qqIntegration'
import { hasRegistry } from './registryModel'

const auth = hasRegistry || cetvia?.workspaceRead ? useAuthStore() : undefined
const tab = ref<'abilities' | 'tools'>('abilities')
</script>

<template>
  <QqIntegrationCard v-if="managesQqIntegration" />
  <div v-if="hasRegistry" class="feature-tabs" aria-label="功能页视图">
    <button type="button" :aria-pressed="tab === 'abilities'" @click="tab = 'abilities'">能力模块</button>
    <button type="button" :aria-pressed="tab === 'tools'" @click="tab = 'tools'">功能模块</button>
  </div>
  <KeepAlive>
    <ModuleAbilities v-if="hasRegistry && tab === 'abilities'"
      :bridge-connected="!!auth?.loggedIn" :bridge-connecting="!!auth?.initializing" />
    <ModuleRegistry v-else-if="hasRegistry && tab === 'tools'" />
    <CetviaWorkspacePage v-else-if="auth && !auth.loggedIn" page="funcs" />
    <BridgeFeatures v-else />
  </KeepAlive>
</template>

<style scoped>
.feature-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 18px; border-bottom: 1px solid var(--wc-line); }
.feature-tabs button { padding: 7px 13px 10px; font: inherit; color: var(--wc-muted); background: transparent; border: 0; border-bottom: 2px solid transparent; cursor: pointer; }
.feature-tabs [aria-pressed="true"] { color: var(--wc-ink); border-color: var(--wc-accent-2); }
.feature-tabs button:focus-visible { outline: 2px solid var(--wc-accent-2); outline-offset: 2px; }
</style>


