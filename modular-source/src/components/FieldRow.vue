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
  border-bottom: 1px dashed #e8dfd2;
}
.row:last-child {
  border-bottom: 0;
}
.lab {
  flex: 0 0 178px;
  font-size: 13.5px;
  color: #d3e5f7;
}
.hint {
  display: block;
  font-size: 11px;
  color: var(--wc-muted-2);
  margin-top: 2px;
}
.ctl {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
