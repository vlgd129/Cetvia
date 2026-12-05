<script setup lang="ts">
defineProps<{
  modelValue: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

function flip(value: boolean) {
  emit('update:modelValue', !value)
}
</script>

<template>
  <button
    type="button"
    class="toggle"
    :class="{ on: modelValue }"
    :disabled="disabled"
    :aria-pressed="modelValue"
    @click="flip(modelValue)"
  >
    <i></i>
  </button>
</template>

<style scoped>
.toggle {
  width: 46px;
  height: 26px;
  border-radius: 13px;
  background: var(--wc-control);
  position: relative;
  cursor: pointer;
  transition: background 0.18s;
  flex: 0 0 auto;
  border: 1px solid var(--wc-line);
  padding: 0;
}
.toggle.on {
  background: var(--wc-action);
}
.toggle i {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #fff;
  transition: transform .18s ease, background .18s ease;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}
.toggle.on i {
  transform: translateX(20px);
  background: var(--wc-action-ink);
}
@media (prefers-reduced-motion: reduce) { .toggle, .toggle i { transition: none; } }
.toggle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
