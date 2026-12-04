<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import AppSidebar from './AppSidebar.vue'

const storageKey = 'cetvia.sidebar-width'
const defaultWidth = 224
const desktopMin = 152
const desktopMax = 400
const keyStep = 12

function readWidth() {
  try {
    const stored = Number(localStorage.getItem(storageKey))
    if (Number.isFinite(stored) && stored > 0) return Math.min(desktopMax, Math.round(stored))
  } catch { /* The divider also works when local storage is unavailable. */ }
  return defaultWidth
}

const preferredWidth = ref(readWidth())
const viewportWidth = ref(typeof window === 'undefined' ? 980 : window.innerWidth)
const minWidth = computed(() => Math.min(desktopMin, Math.floor(viewportWidth.value * 0.3)))
const maxWidth = computed(() => Math.min(desktopMax, Math.floor(viewportWidth.value * 0.42)))
const previewWidth = ref<number>()
const width = computed(() => limitWidth(previewWidth.value ?? preferredWidth.value))
let drag: { id: number; x: number; width: number } | undefined

function limitWidth(value: number) {
  return Math.min(maxWidth.value, Math.max(minWidth.value, Math.round(value)))
}

function saveWidth(value: number) {
  preferredWidth.value = value
  try { localStorage.setItem(storageKey, String(value)) }
  catch { /* Keep the choice for this window. */ }
}

function onWindowResize() {
  viewportWidth.value = window.innerWidth
}

function startResize(event: PointerEvent) {
  if (event.button !== 0 || drag || minWidth.value === maxWidth.value) return
  const divider = event.currentTarget as HTMLElement
  divider.setPointerCapture(event.pointerId)
  divider.focus({ preventScroll: true })
  event.preventDefault()
  drag = { id: event.pointerId, x: event.clientX, width: width.value }
  previewWidth.value = width.value
}

function resize(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return
  previewWidth.value = limitWidth(drag.width + event.clientX - drag.x)
}

function finishResize(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return
  if (event.type === 'pointerup') resize(event)
  const resizedWidth = width.value
  if (resizedWidth !== drag.width) saveWidth(resizedWidth)
  drag = undefined
  previewWidth.value = undefined
}

function resizeWithKeys(event: KeyboardEvent) {
  if (drag) return
  let nextWidth: number
  switch (event.key) {
    case 'ArrowLeft': nextWidth = width.value - keyStep; break
    case 'ArrowRight': nextWidth = width.value + keyStep; break
    case 'Home': nextWidth = minWidth.value; break
    case 'End': nextWidth = maxWidth.value; break
    default: return
  }
  event.preventDefault()
  const resizedWidth = limitWidth(nextWidth)
  if (resizedWidth !== width.value) saveWidth(resizedWidth)
}

onMounted(() => window.addEventListener('resize', onWindowResize))
onUnmounted(() => window.removeEventListener('resize', onWindowResize))
</script>

<template>
  <div class="sidebar-frame" :style="{ '--wc-sidebar-w': `${width}px` }">
    <AppSidebar id="cetvia-sidebar" />
    <div class="sidebar-divider" :class="{ 'is-resizing': previewWidth !== undefined }"
      role="separator" aria-orientation="vertical" aria-controls="cetvia-sidebar"
      aria-label="导航栏宽度" :aria-valuemin="minWidth" :aria-valuemax="maxWidth" :aria-valuenow="width"
      tabindex="0" title="拖动调整导航栏宽度，双击恢复默认"
      @pointerdown="startResize" @pointermove="resize" @pointerup="finishResize"
      @pointercancel="finishResize" @lostpointercapture="finishResize" @keydown="resizeWithKeys"
      @dblclick="saveWidth(defaultWidth)" />
  </div>
</template>

<style scoped>
.sidebar-frame {
  position: relative;
  display: flex;
  flex: 0 0 var(--wc-sidebar-w);
  min-width: 0;
}
.sidebar-divider {
  position: absolute;
  inset: 0 0 0 auto;
  width: 12px;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}
.sidebar-divider::before,
.sidebar-divider::after {
  position: absolute;
  right: 0;
  content: '';
}
.sidebar-divider::before {
  inset-block: 0;
  width: 2px;
}
.sidebar-divider::after {
  top: 50%;
  right: 1px;
  width: 3px;
  height: 30px;
  border-radius: 3px;
  background: var(--wc-muted);
  transform: translateY(-50%);
}
.sidebar-divider:hover::before,
.sidebar-divider:focus-visible::before,
.sidebar-divider.is-resizing::before,
.sidebar-divider:hover::after,
.sidebar-divider:focus-visible::after,
.sidebar-divider.is-resizing::after {
  background: var(--wc-ink);
}
.sidebar-divider:focus-visible {
  outline: 2px solid var(--wc-ink);
  outline-offset: -3px;
}
</style>
