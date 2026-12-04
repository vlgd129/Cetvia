<script setup lang="ts">
import { toasts } from './toast'
</script>

<template>
  <div class="toast-stack" aria-live="polite">
    <!-- 不用 TransitionGroup：Vue 3.5 在 Windows 下有 parentNode 崩溃，
         列表为空/移除时会把整个应用的渲染队列打断 -->
    <div v-for="t in toasts" :key="t.id" class="toast" :class="t.kind">{{ t.text }}</div>
  </div>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  left: 50%;
  bottom: 28px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  z-index: 100;
  pointer-events: none;
}
.toast {
  background: rgba(50, 40, 30, 0.94);
  color: #fff;
  padding: 9px 18px;
  border-radius: var(--wc-radius-md);
  font-size: 12.5px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  animation: toast-in 0.2s ease-out;
}
.toast.error {
  background: rgba(158, 63, 46, 0.95);
}
@keyframes toast-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
</style>
