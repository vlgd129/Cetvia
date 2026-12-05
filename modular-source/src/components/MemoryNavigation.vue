<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
const route = useRoute()
const auth = useAuthStore()
</script>
<template>
  <nav class="memory-nav" aria-label="记忆视图">
    <router-link to="/starmap" :aria-current="route.path.startsWith('/starmap') ? 'page' : undefined">星图</router-link>
    <router-link to="/local-memory" :aria-current="route.path === '/local-memory' ? 'page' : undefined">本机记忆库</router-link>
    <router-link to="/memories" :aria-current="route.path === '/memories' ? 'page' : undefined">{{ auth.loggedIn ? '伙伴的记忆条目' : '我的文字笔记' }}</router-link>
  </nav>
</template>
<style scoped>
.memory-nav { display:flex; flex:0 0 auto; align-items:center; gap:4px; padding:4px; margin:4px var(--wc-content-gutter) 0; align-self:flex-start; max-width:calc(100% - 2 * var(--wc-content-gutter)); overflow-x:auto; background:var(--wc-control); border:1px solid var(--wc-line); border-radius:12px; }
.memory-nav a { color:var(--wc-ink-2); padding:6px 12px; font-size:var(--wc-font-sm); text-decoration:none; white-space:nowrap; border-radius:8px; }
.memory-nav a:hover,.memory-nav a:focus-visible { color:var(--wc-ink); background:var(--wc-control); }
.memory-nav a[aria-current=page] { color:var(--wc-ink); background:var(--wc-action-soft,rgba(142,216,203,.16)); }
</style>
