<script lang="ts">
export interface AvatarCrop {
  zoom: number
  centerX: number
  centerY: number
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, watchPostEffect } from 'vue'

const props = defineProps<{ src: string; initialCrop?: AvatarCrop | null }>()
const emit = defineEmits<{
  apply: [dataUrl: string, crop: AvatarCrop]
  cancel: []
}>()
const dialog = ref<HTMLDialogElement | null>(null)
const stage = ref<HTMLElement | null>(null)
const image = ref<HTMLImageElement | null>(null)
const preview = ref<HTMLCanvasElement | null>(null)
const thumbnail = ref<HTMLCanvasElement | null>(null)
const size = ref<{ width: number; height: number } | null>(null)
const crop = ref<AvatarCrop>({ zoom: 1, centerX: 0, centerY: 0 })
const error = ref('')
const dragging = ref(false)
let pointer: { id: number; x: number; y: number } | null = null

// Keep the crop in source pixels so the preview, output and reopened draft use the same rectangle.
const side = computed(() => size.value ? Math.min(size.value.width, size.value.height) / crop.value.zoom : 1)
const origin = computed(() => ({
  x: crop.value.centerX - side.value / 2,
  y: crop.value.centerY - side.value / 2,
}))
const outputSize = computed(() => Math.max(1, Math.min(512, Math.floor(side.value))))

function renderCrop(canvas: HTMLCanvasElement, source: HTMLImageElement) {
  const context = canvas.getContext('2d')
  if (!context) throw new Error()
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, origin.value.x, origin.value.y, side.value, side.value, 0, 0, canvas.width, canvas.height)
}

watchPostEffect(() => {
  if (!size.value || !image.value || !preview.value || !thumbnail.value) return
  try {
    renderCrop(preview.value, image.value)
    renderCrop(thumbnail.value, image.value)
    error.value = ''
  } catch {
    error.value = '无法预览这张图片，请取消后重新选择。'
  }
})

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}
function setCrop(zoom: number, centerX: number, centerY: number) {
  if (!size.value) return
  const { width, height } = size.value
  const boundedZoom = clamp(zoom, 1, 4)
  const half = Math.min(width, height) / boundedZoom / 2
  crop.value = {
    zoom: boundedZoom,
    centerX: clamp(centerX, half, width - half),
    centerY: clamp(centerY, half, height - half),
  }
}
function reset() {
  if (size.value) setCrop(1, size.value.width / 2, size.value.height / 2)
}
function loaded() {
  if (!image.value?.naturalWidth || !image.value.naturalHeight) return
  size.value = { width: image.value.naturalWidth, height: image.value.naturalHeight }
  const initial = props.initialCrop
  if (initial && [initial.zoom, initial.centerX, initial.centerY].every(Number.isFinite)) {
    setCrop(initial.zoom, initial.centerX, initial.centerY)
  } else {
    reset()
  }
}
watch(() => props.src, () => {
  size.value = null
  error.value = ''
  pointer = null
  dragging.value = false
})
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())

function zoomImage(event: Event) {
  setCrop((event.currentTarget as HTMLInputElement).valueAsNumber, crop.value.centerX, crop.value.centerY)
}
function moveImage(dx: number, dy: number) {
  const width = stage.value?.getBoundingClientRect().width
  if (!width || !size.value) return
  const scale = side.value / width
  setCrop(crop.value.zoom, crop.value.centerX - dx * scale, crop.value.centerY - dy * scale)
}
function startDrag(event: PointerEvent) {
  if (!size.value || !stage.value || pointer || event.button !== 0) return
  stage.value.focus({ preventScroll: true })
  stage.value.setPointerCapture(event.pointerId)
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
  dragging.value = true
}
function drag(event: PointerEvent) {
  if (pointer?.id !== event.pointerId) return
  moveImage(event.clientX - pointer.x, event.clientY - pointer.y)
  pointer.x = event.clientX
  pointer.y = event.clientY
}
function endDrag(event: PointerEvent) {
  if (pointer?.id !== event.pointerId) return
  pointer = null
  dragging.value = false
  if (stage.value?.hasPointerCapture(event.pointerId)) stage.value.releasePointerCapture(event.pointerId)
}
function moveByKey(event: KeyboardEvent) {
  const directions: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  }
  const direction = directions[event.key]
  if (!direction) return
  event.preventDefault()
  const step = event.shiftKey ? 10 : 1
  moveImage(direction[0] * step, direction[1] * step)
}
function apply() {
  if (!preview.value || !image.value || !size.value) return
  try {
    renderCrop(preview.value, image.value)
    emit('apply', preview.value.toDataURL('image/png'), { ...crop.value })
  } catch {
    error.value = '未能生成裁剪后的头像，请重试或重新选择图片。'
  }
}
</script>

<template>
  <dialog ref="dialog" class="crop-dialog" data-testid="avatar-crop-dialog" aria-labelledby="crop-title"
    aria-describedby="crop-help" @cancel.prevent="emit('cancel')">
    <header class="crop-header">
      <div>
        <h2 id="crop-title">裁剪伙伴头像</h2>
        <p id="crop-help">拖动图片调整位置，也可以用方向键微调。</p>
      </div>
      <div v-if="size" class="crop-mini" aria-hidden="true">
        <canvas ref="thumbnail" width="84" height="84"></canvas>
      </div>
    </header>

    <div ref="stage" class="crop-stage" :class="{ dragging }" data-testid="avatar-crop-stage"
      tabindex="0" autofocus role="group" aria-label="头像取景框" aria-describedby="crop-help"
      @keydown="moveByKey" @pointerdown="startDrag" @pointermove="drag" @pointerup="endDrag"
      @pointercancel="endDrag" @lostpointercapture="endDrag">
      <img :key="src" ref="image" :src="src" hidden alt="" @load="loaded"
        @error="error = '图片无法打开，请取消后重新选择一张图片。'" />
      <canvas v-if="size" ref="preview" :width="outputSize" :height="outputSize" aria-hidden="true"></canvas>
      <span v-if="!size" role="status">{{ error ? '无法预览' : '正在读取图片…' }}</span>
      <i v-else class="crop-guides" aria-hidden="true"></i>
    </div>

    <div class="zoom-row">
      <label for="avatar-crop-zoom">缩放</label>
      <input id="avatar-crop-zoom" type="range" min="1" max="4" step="0.01" :value="crop.zoom"
        :aria-valuetext="`${Math.round(crop.zoom * 100)}%`" :disabled="!size" data-testid="avatar-crop-zoom" @input="zoomImage" />
      <output for="avatar-crop-zoom">{{ Math.round(crop.zoom * 100) }}%</output>
    </div>
    <p v-if="error" class="crop-error" role="alert">{{ error }}</p>
    <footer>
      <button type="button" class="reset" :disabled="!size" data-testid="avatar-crop-reset" @click="reset">重置</button>
      <button type="button" data-testid="avatar-crop-cancel" @click="emit('cancel')">取消</button>
      <button type="button" class="primary" :disabled="!size" data-testid="avatar-crop-apply" @click="apply">使用此头像</button>
    </footer>
  </dialog>
</template>

<style scoped>
.crop-dialog {
  box-sizing: border-box;
  width: min(390px, calc(100vw - 24px));
  max-height: calc(100dvh - 24px);
  overflow: auto;
  overscroll-behavior: contain;
  margin: auto;
  padding: clamp(14px, 3vw, 23px);
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  box-shadow: var(--wc-shadow-pop);
  color: var(--wc-ink);
  font-family: var(--wc-font-ui);
}
.crop-dialog::backdrop { background: rgb(3 12 21 / .77); }
.crop-header, .zoom-row, footer { display: flex; align-items: center; gap: 12px; }
.crop-header { justify-content: space-between; margin-bottom: 16px; }
.crop-header h2 { margin: 0; font-size: var(--wc-font-xxl); font-weight: 650; }
.crop-header p { margin: 5px 0 0; color: var(--wc-ink-2); font-size: var(--wc-font-sm); line-height: 1.6; }
.crop-mini, .crop-stage {
  position: relative;
  overflow: hidden;
  isolation: isolate;
}
.crop-mini {
  flex: 0 0 42px;
  height: 42px;
  border-radius: 12px;
  background: #12374f;
  box-shadow: 0 0 0 1px var(--wc-line);
}
.crop-stage {
  display: grid;
  place-items: center;
  width: min(100%, max(154px, 46dvh));
  aspect-ratio: 1;
  margin-inline: auto;
  touch-action: none;
  user-select: none;
  cursor: grab;
  background: repeating-conic-gradient(#244050 0 25%, #1c3442 0 50%) 0 0 / 16px 16px;
  box-shadow: 0 0 0 1px var(--wc-line);
}
.crop-stage:focus-visible { outline: 2px solid var(--wc-focus); outline-offset: 3px; }
.crop-stage.dragging { cursor: grabbing; }
.crop-stage canvas, .crop-mini canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.crop-guides {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background-image:
    linear-gradient(90deg, transparent calc(100% - 1px), rgb(255 255 255 / .55) 0),
    linear-gradient(0deg, transparent calc(100% - 1px), rgb(255 255 255 / .55) 0);
  background-size: calc(100% / 3) calc(100% / 3);
}
.crop-stage:hover .crop-guides, .crop-stage.dragging .crop-guides { opacity: 1; }
.zoom-row { margin-top: 16px; font-size: var(--wc-font-sm); }
.zoom-row input { flex: 1; min-width: 0; accent-color: var(--wc-action); }
.zoom-row output { width: 4ch; text-align: right; font-variant-numeric: tabular-nums; }
.crop-error { color: #ffe1e5; font-size: var(--wc-font-sm); }
footer { flex-wrap: wrap; gap: 8px; margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--wc-line); }
button {
  min-height: 34px;
  padding: 6px 12px;
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-sm);
  background: var(--wc-control);
  color: var(--wc-ink);
  font: inherit;
  font-size: var(--wc-font-sm);
  cursor: pointer;
}
button:hover:enabled { border-color: var(--wc-action); }
button:disabled { opacity: .55; cursor: default; }
.reset { margin-right: auto; }
.primary { background: var(--wc-action); color: var(--wc-action-ink); font-weight: 650; }
</style>
