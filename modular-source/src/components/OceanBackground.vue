<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { currentHour, ocean } from '@/stores/appearance'
import { oceanVertexShader as VERT, oceanFragmentShader as FRAG } from '@/graphics/oceanShader'

const props = defineProps<{ paused?: boolean; preview?: boolean }>()
const canvasEl = ref<HTMLCanvasElement | null>(null)
let gl: WebGLRenderingContext | null = null
let raf = 0
let lost = false
let program: WebGLProgram | null = null
let buffer: WebGLBuffer | null = null
let reduceMotion: MediaQueryList | null = null
let mounted = false
let focused = true
let drawnFrames = 0

function compile(glc: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = glc.createShader(type)
  if (!sh) return null
  glc.shaderSource(sh, src)
  glc.compileShader(sh)
  if (!glc.getShaderParameter(sh, glc.COMPILE_STATUS)) {
    console.warn('[ocean] shader 编译失败：', glc.getShaderInfoLog(sh))
    glc.deleteShader(sh)
    return null
  }
  return sh
}

let uni: Record<string, WebGLUniformLocation | null> = {}

function disposeGL() {
  if (gl && !gl.isContextLost()) {
    if (buffer) gl.deleteBuffer(buffer)
    if (program) gl.deleteProgram(program)
  }
  buffer = null
  program = null
  uni = {}
  gl = null
}

function initGL(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' })
  if (!ctx) {
    lost = true
    canvas.dataset.state = 'no-webgl'
    return
  }
  gl = ctx
  lost = false
  const vs = compile(ctx, ctx.VERTEX_SHADER, VERT)
  const precision = ctx.getShaderPrecisionFormat(ctx.FRAGMENT_SHADER, ctx.HIGH_FLOAT)
  const fs = compile(ctx, ctx.FRAGMENT_SHADER, precision?.precision ? FRAG : FRAG.replace('precision highp float;', 'precision mediump float;'))
  if (!vs || !fs) {
    if (vs) ctx.deleteShader(vs)
    if (fs) ctx.deleteShader(fs)
    lost = true
    canvas.dataset.state = 'shader-fail'
    return
  }
  const prog = ctx.createProgram()
  if (!prog) {
    ctx.deleteShader(vs)
    ctx.deleteShader(fs)
    lost = true
    canvas.dataset.state = 'link-fail'
    return
  }
  ctx.attachShader(prog, vs)
  ctx.attachShader(prog, fs)
  ctx.linkProgram(prog)
  ctx.deleteShader(vs)
  ctx.deleteShader(fs)
  if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
    console.warn('[ocean] program 链接失败：', ctx.getProgramInfoLog(prog))
    lost = true
    ctx.deleteProgram(prog)
    canvas.dataset.state = 'link-fail'
    return
  }
  ctx.useProgram(prog)
  program = prog
  canvas.dataset.state = 'ok'

  const buf = ctx.createBuffer()
  if (!buf) {
    lost = true
    canvas.dataset.state = 'buffer-fail'
    disposeGL()
    return
  }
  buffer = buf
  ctx.bindBuffer(ctx.ARRAY_BUFFER, buf)
  ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), ctx.STATIC_DRAW)
  const loc = ctx.getAttribLocation(prog, 'aPos')
  ctx.enableVertexAttribArray(loc)
  ctx.vertexAttribPointer(loc, 2, ctx.FLOAT, false, 0, 0)

  uni = {
    uRes: ctx.getUniformLocation(prog, 'uRes'),
    uTime: ctx.getUniformLocation(prog, 'uTime'),
    uHour: ctx.getUniformLocation(prog, 'uHour'),
    uWave: ctx.getUniformLocation(prog, 'uWave'),
    uGlow: ctx.getUniformLocation(prog, 'uGlow'),
  }
}

const renderProfiles = {
  preview: { fps: 60, pixels: 1_900_000, maxDpr: 1.5, scale: 1 },
  normal: { fps: 30, pixels: 1_350_000, maxDpr: 1.25, scale: 1 },
  quiet: { fps: 24, pixels: 900_000, maxDpr: 1, scale: 0.8 },
}
let quality = 1
let slowFrames = 0

function renderProfile() {
  if (ocean.powerSave) return renderProfiles.quiet
  if (props.preview) return renderProfiles.preview
  return focused ? renderProfiles.normal : renderProfiles.quiet
}

function animating() {
  return !props.paused && !reduceMotion?.matches
}

function resize() {
  const c = canvasEl.value
  if (!c || !gl) return
  const width = Math.max(1, window.innerWidth)
  const height = Math.max(1, window.innerHeight)
  const profile = renderProfile()
  const limit = Math.sqrt(profile.pixels / (width * height))
  const scale = Math.min(limit, Math.min(profile.maxDpr, window.devicePixelRatio || 1) * profile.scale) * quality
  const w = Math.max(1, Math.floor(width * scale))
  const h = Math.max(1, Math.floor(height * scale))
  if (c.width !== w) c.width = w
  if (c.height !== h) c.height = h
  gl.viewport(0, 0, w, h)
  gl.uniform2f(uni.uRes!, w, h)
}

let elapsed = 0
let lastTs = 0
let lastHour: number | undefined

/** 渲染一帧（raf 与调试入口共用） */
function renderOnce(ts: number) {
  if (!gl || lost || document.hidden) return
  const dt = lastTs ? Math.min(0.1, Math.max(0, (ts - lastTs) / 1000)) : 0
  lastTs = ts
  if (animating()) elapsed += dt * ocean.speed

  const c = canvasEl.value
  if (!c) return

  const hNow = currentHour.value
  if (hNow !== lastHour) {
    lastHour = hNow
    gl.uniform1f(uni.uHour!, hNow)
    c.dataset.hour = hNow.toFixed(2)
  }
  gl.uniform1f(uni.uTime!, elapsed)
  gl.uniform1f(uni.uWave!, ocean.wave)
  gl.uniform1f(uni.uGlow!, ocean.glow)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  drawnFrames++
}

let nextDraw = 0

function frame(ts: number) {
  raf = 0
  if (!mounted || lost || document.hidden || !animating()) return
  raf = requestAnimationFrame(frame)
  if (ts + 0.5 < nextDraw) return
  const interval = 1000 / renderProfile().fps
  if (lastTs && quality > 0.7) {
    slowFrames = ts - lastTs > interval * 1.65 ? slowFrames + 1 : Math.max(0, slowFrames - 1)
    if (slowFrames >= 32) {
      quality = Math.max(0.7, quality - 0.1)
      slowFrames = 0
      resize()
    }
  }
  nextDraw = (ts - nextDraw > interval ? ts : nextDraw) + interval
  renderOnce(ts)
}

function resume() {
  cancelAnimationFrame(raf)
  raf = 0
  lastTs = 0
  nextDraw = 0
  slowFrames = 0
  if (!mounted || document.hidden || lost) return
  resize()
  const now = performance.now()
  renderOnce(now)
  if (animating()) {
    nextDraw = now + 1000 / renderProfile().fps
    raf = requestAnimationFrame(frame)
  }
}

function updateFocus() {
  const next = document.hasFocus()
  if (focused !== next) {
    focused = next
    resetQuality()
  }
}

function resetQuality() {
  quality = 1
  resume()
}

function contextLost(event: Event) {
  event.preventDefault()
  cancelAnimationFrame(raf)
  raf = 0
  lost = true
  if (canvasEl.value) canvasEl.value.dataset.state = 'context-lost'
}

function contextRestored() {
  disposeGL()
  lastHour = undefined
  if (canvasEl.value) initGL(canvasEl.value)
  resume()
}

onMounted(() => {
  const c = canvasEl.value
  if (!c) return
  mounted = true
  focused = document.hasFocus()
  reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  reduceMotion.addEventListener('change', resume)
  c.addEventListener('webglcontextlost', contextLost)
  c.addEventListener('webglcontextrestored', contextRestored)
  document.addEventListener('visibilitychange', resume)
  window.addEventListener('resize', resume)
  window.addEventListener('focus', updateFocus)
  window.addEventListener('blur', updateFocus)
  initGL(c)
  resume()
  // 调试入口：后台标签页 raf 被冻住时，手动画一帧用
  ;(window as any).__oceanPoke = () => renderOnce(performance.now())
  ;(window as any).__oceanInspect = () => ({ frames: drawnFrames, elapsed, quality,
    width: c.width, height: c.height, active: Boolean(raf), state: c.dataset.state, targetFps: animating() && !document.hidden ? renderProfile().fps : 0 })
})

onBeforeUnmount(() => {
  mounted = false
  cancelAnimationFrame(raf)
  reduceMotion?.removeEventListener('change', resume)
  document.removeEventListener('visibilitychange', resume)
  canvasEl.value?.removeEventListener('webglcontextlost', contextLost)
  canvasEl.value?.removeEventListener('webglcontextrestored', contextRestored)
  window.removeEventListener('resize', resume)
  window.removeEventListener('focus', updateFocus)
  window.removeEventListener('blur', updateFocus)
  delete (window as any).__oceanPoke
  delete (window as any).__oceanInspect
  disposeGL()
})

watch([() => ocean.powerSave, () => props.preview], resetQuality)
watch(() => props.paused, () => {
  if (props.paused) {
    cancelAnimationFrame(raf)
    raf = 0
  } else resume()
})

watch(
  () => ocean.speed,
  () => {
    lastTs = 0
  },
)

watch([currentHour, () => ocean.wave, () => ocean.glow], () => {
  if (!animating() && !props.paused) renderOnce(performance.now())
})
</script>

<template>
  <div class="ocean-background" aria-hidden="true">
    <canvas ref="canvasEl" class="ocean-canvas"></canvas>
  </div>
</template>

<style scoped>
.ocean-background {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  display: block;
  z-index: 0;
  pointer-events: none;
  /* WebGL 不可用时退回静态深海渐变，别白屏 */
  background: linear-gradient(180deg, #163c60 0%, #8aa7b5 54%, #476a79 56%, #0c4352 72%, #062635 100%);
}
.ocean-canvas { display: block; width: 100%; height: 100%; }
.ocean-canvas[data-state]:not([data-state="ok"]) { visibility: hidden; }
</style>
