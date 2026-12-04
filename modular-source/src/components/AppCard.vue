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
  padding: 14px 18px 12px;
  border-bottom: 1px solid var(--wc-line);
}
.card-head b {
  font-size: 14px;
  font-weight: 650;
  color: var(--wc-ink);
  text-shadow: var(--wc-text-shadow);
}
.card-head span {
  font-size: 12px;
  color: var(--wc-muted);
  text-shadow: var(--wc-text-shadow);
}
.card-body {
  padding: 8px 18px 14px;
}
</style>
