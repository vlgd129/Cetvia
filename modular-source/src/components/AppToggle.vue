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
  background: #d3c9bb;
  position: relative;
  cursor: pointer;
  transition: background 0.18s;
  flex: 0 0 auto;
  border: 0;
  padding: 0;
}
.toggle.on {
  background: linear-gradient(90deg, var(--wc-accent-2), var(--wc-accent));
}
.toggle i {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #fff;
  transition: left 0.18s;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
}
.toggle.on i {
  left: 23px;
}
.toggle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
