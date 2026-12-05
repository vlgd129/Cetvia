<script setup lang="ts">
defineProps<{
  label: string
  hint?: string
}>()
</script>

<template>
  <div class="row">
    <div class="lab">
      {{ label }}
      <span v-if="hint" class="hint">{{ hint }}</span>
    </div>
    <div class="ctl">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 11px 0;
  border-bottom: 1px solid var(--wc-divider);
}
.row:last-child {
  border-bottom: 0;
}
.lab {
  flex: 0 1 178px;
  font-size: 13.5px;
  color: var(--wc-ink-2);
}
.hint {
  display: block;
  font-size: 11px;
  color: var(--wc-muted-2);
  margin-top: 2px;
}
.ctl {
  min-width: 0;
  flex-wrap: wrap;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
}
@media (max-width: 760px) {
  .row { flex-wrap: wrap; gap: 8px; }
  .lab { flex-basis: 100%; }
}
</style>
