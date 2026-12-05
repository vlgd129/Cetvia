<script setup lang="ts">
defineProps<{
  title: string
  hint?: string
}>()
</script>

<template>
  <section class="card">
    <header class="card-head">
      <b>{{ title }}</b>
      <span v-if="hint">{{ hint }}</span>
    </header>
    <div class="card-body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.card {
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  margin-top: 16px;
  box-shadow: var(--wc-shadow);
  overflow: hidden;
}
.card-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 3px 12px;
  padding: 17px 20px 13px;
  background: linear-gradient(110deg, rgb(235 215 169 / .055), transparent 64%);
}
.card-head b {
  font-size: var(--wc-font-xl);
  font-weight: 600;
  color: var(--wc-ink);
  text-shadow: var(--wc-text-shadow);
}
.card-head span {
  font-size: 12px;
  color: var(--wc-muted);
  text-shadow: var(--wc-text-shadow);
}
.card-body {
  padding: 9px 20px 15px;
}
</style>
