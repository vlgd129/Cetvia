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
  <div class="feature-page">
    <div v-if="hasRegistry" class="feature-tabs" role="group" aria-label="功能页视图">
      <button type="button" :aria-pressed="tab === 'abilities'" @click="tab = 'abilities'">能力模块</button>
      <button type="button" :aria-pressed="tab === 'tools'" @click="tab = 'tools'">功能模块</button>
    </div>
    <QqIntegrationCard v-if="managesQqIntegration" />
    <KeepAlive>
      <ModuleAbilities v-if="hasRegistry && tab === 'abilities'"
        :bridge-connected="!!auth?.loggedIn" :bridge-connecting="!!auth?.initializing" />
      <ModuleRegistry v-else-if="hasRegistry && tab === 'tools'" />
      <CetviaWorkspacePage v-else-if="auth && !auth.loggedIn" page="funcs" />
      <BridgeFeatures v-else />
    </KeepAlive>
  </div>
</template>

<style scoped>
.feature-page { max-width: 1160px; margin-inline: auto; container: features / inline-size; }
.feature-tabs { display: flex; flex-wrap: wrap; gap: 4px; width: fit-content; margin-bottom: 18px; padding: 3px; border: 1px solid var(--wc-line); border-radius: 12px; background: var(--wc-panel); }
.feature-tabs button { min-height: 34px; padding: 5px 16px; border: 1px solid transparent; border-radius: 9px; background: transparent; color: var(--wc-ink-2); font: inherit; font-size: 13px; cursor: pointer; }
.feature-tabs [aria-pressed="true"] { color: var(--wc-ink); border-color: var(--wc-line); background: var(--wc-warm); font-weight: 650; }
.feature-tabs button:hover { color: var(--wc-ink); }
.feature-tabs button:focus-visible { outline: 2px solid var(--wc-accent-2); outline-offset: 2px; }
</style>


