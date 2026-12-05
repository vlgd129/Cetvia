<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import OceanBackground from './OceanBackground.vue'
import { cetvia } from '@/cetvia'
import { propertySnapshot } from '@/stores/wallpaperProperties'
import {
  setWallpaperSceneStatus, wallpaper, wallpaperInitialized,
  wallpaperSceneId, wallpaperSceneRetryCount,
} from '@/stores/appearance'

const props = defineProps<{ covered?: boolean; preview?: boolean; quiet?: boolean }>()
const video = ref<HTMLVideoElement>()
const sceneVideo = ref<HTMLVideoElement>()
const sceneSnapshot = ref<HTMLCanvasElement>()
const frame = ref<HTMLIFrameElement>()
const failed = ref(false)
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
const scene = computed(() => wallpaper.value?.kind === 'scene' ? wallpaper.value : null)
const reduceMotion = ref(reduced.matches)
const hidden = ref(document.hidden)
const covered = computed(() => props.covered && !props.preview)
const paused = computed(() => hidden.value || reduceMotion.value || covered.value || Boolean(props.quiet))
const releaseWebFrame = ref(false)
const snapshotId = ref<string>()
const sceneReady = ref(false)
let webFrameTimer: number | undefined
let pointerFrame = 0
let pointerSentAt = -Infinity
let pointerX = 0
let pointerY = 0

function syncWebProperties() {
  const settings = propertySnapshot.value
  if (wallpaper.value?.kind !== 'web' || settings?.id !== wallpaper.value.id) return
  frame.value?.contentWindow?.postMessage({
    type: 'cetvia:global-wallpaper', action: 'properties', values: settings.values,
  }, '*')
}

function webLoaded() {
  if (hidden.value && !webFrameTimer) syncVisibility()
  syncMotion()
  syncWebProperties()
}

watch(propertySnapshot, syncWebProperties, { flush: 'post' })

function syncVisibility() {
  hidden.value = document.hidden
  window.clearTimeout(webFrameTimer)
  webFrameTimer = undefined
  if (!hidden.value) {
    releaseWebFrame.value = false
  } else if (frame.value) {
    // Keep state during quick task switches. Unmount when idle so projects with
    // their own timers or workers also release their resources while minimized.
    webFrameTimer = window.setTimeout(() => {
      webFrameTimer = undefined
      releaseWebFrame.value = true
    }, 1600)
  }
}

function syncReducedMotion() {
  reduceMotion.value = reduced.matches
}

function syncMotion() {
  const shouldPause = paused.value
  frame.value?.contentWindow?.postMessage({ type: 'cetvia:global-wallpaper', action: 'pause', paused: shouldPause }, '*')
  const media = video.value
  if (media) {
    if (shouldPause) media.pause()
    else void media.play().catch(() => {})
  }
}

watch([paused, video], syncMotion, { flush: 'post' })

function sceneError(error: unknown) {
  const message = error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : ''
  return /[\u3400-\u9fff]/.test(message) ? message : '无法播放 Wallpaper Engine 场景。'
}

function saveSceneFrame(id: string, player: HTMLVideoElement) {
  const canvas = sceneSnapshot.value
  if (!canvas || wallpaperSceneId.value !== id || !player.videoWidth || !player.videoHeight) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const scale = Math.min(1, 1120 / player.videoWidth, 720 / player.videoHeight)
  canvas.width = Math.max(1, Math.round(player.videoWidth * scale))
  canvas.height = Math.max(1, Math.round(player.videoHeight * scale))
  try {
    ctx.drawImage(player, 0, 0, canvas.width, canvas.height)
    snapshotId.value = id
  } catch { snapshotId.value = undefined }
}

watch([wallpaperSceneId, sceneVideo, paused, wallpaperSceneRetryCount],
  ([id, element, shouldPause], _previous, onCleanup) => {
    sceneReady.value = false
    if (!id || !element) return
    if (shouldPause) {
      setWallpaperSceneStatus({ id, phase: 'paused' })
      return
    }
    const sceneId = id
    const player = element
    let active = true
    let stream: MediaStream | undefined
    let firstFrame: number | undefined
    let firstFrameTimeout: number | undefined

    function stopScene() {
      if (!active) return
      active = false
      window.clearTimeout(firstFrameTimeout)
      if (firstFrame !== undefined) player.cancelVideoFrameCallback(firstFrame)
      if (sceneReady.value) saveSceneFrame(sceneId, player)
      player.pause()
      for (const track of stream?.getTracks() ?? []) track.stop()
      if (player.srcObject === stream) player.srcObject = null
      void cetvia?.wallpaperSceneStop?.(sceneId).catch(() => {})
    }

    function playbackFailed(error: unknown) {
      if (!active) return
      setWallpaperSceneStatus({ id: sceneId, phase: 'error', message: sceneError(error) })
      stopScene()
      sceneReady.value = false
    }

    onCleanup(stopScene)
    setWallpaperSceneStatus({ id, phase: 'loading' })
    void (async () => {
      if (!cetvia?.wallpaperSceneStart || !navigator.mediaDevices?.getUserMedia) throw new Error('此窗口暂时无法播放 Workshop 场景。')
      const { sourceId } = await cetvia.wallpaperSceneStart(id)
      if (!active) return
      if (!sourceId.startsWith('window:')) throw new Error('没有找到 Wallpaper Engine 场景窗口。')
      firstFrameTimeout = window.setTimeout(() => {
        playbackFailed(new Error('等待 Wallpaper Engine 场景的第一帧超时，请重试。'))
      }, 12000)
      const video = {
        mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId,
          maxFrameRate: 30, maxWidth: 1280, maxHeight: 720 },
      } as MediaTrackConstraints
      const captured = await navigator.mediaDevices.getUserMedia({ video, audio: false })
      if (!active) {
        for (const track of captured.getTracks()) track.stop()
        return
      }
      stream = captured
      const [track] = captured.getVideoTracks()
      if (track?.readyState !== 'live') throw new Error('Wallpaper Engine 场景窗口已关闭。')
      track.addEventListener('ended', () => playbackFailed(new Error('Wallpaper Engine 场景窗口已关闭。')), { once: true })
      player.srcObject = stream
      firstFrame = player.requestVideoFrameCallback(() => {
        firstFrame = undefined
        if (!active) return
        window.clearTimeout(firstFrameTimeout)
        sceneReady.value = true
        setWallpaperSceneStatus({ id, phase: 'playing' })
      })
      await player.play()
    })().catch(playbackFailed)
  }, { flush: 'post' },
)

function followPointer(event: PointerEvent) {
  if (!frame.value || paused.value) return
  pointerX = event.clientX
  pointerY = event.clientY
  if (pointerFrame) return
  pointerFrame = requestAnimationFrame(now => {
    pointerFrame = 0
    if (paused.value || now - pointerSentAt < 1000 / 30) return
    pointerSentAt = now
    frame.value?.contentWindow?.postMessage({
      type: 'cetvia:global-wallpaper', action: 'pointer', x: pointerX, y: pointerY,
    }, '*')
  })
}

watch(() => wallpaper.value?.id, () => {
  failed.value = false
  snapshotId.value = undefined
})
onMounted(() => {
  document.addEventListener('visibilitychange', syncVisibility)
  reduced.addEventListener('change', syncReducedMotion)
  window.addEventListener('pointermove', followPointer, { passive: true })
})
onBeforeUnmount(() => {
  window.clearTimeout(webFrameTimer)
  cancelAnimationFrame(pointerFrame)
  document.removeEventListener('visibilitychange', syncVisibility)
  reduced.removeEventListener('change', syncReducedMotion)
  window.removeEventListener('pointermove', followPointer)
})
</script>

<template>
  <OceanBackground v-if="wallpaperInitialized && (!wallpaper || failed)" :paused="covered || quiet" :preview="preview" />
  <div v-else class="desktop-wallpaper" aria-hidden="true">
    <template v-if="wallpaper">
      <img v-if="wallpaper.kind === 'image'" :key="wallpaper.id" :src="wallpaper.url" alt="" @error="failed = true" />
      <video v-else-if="wallpaper.kind === 'video'" :key="wallpaper.id" ref="video"
        :src="wallpaper.url" muted loop playsinline preload="metadata" @loadeddata="syncMotion" @error="failed = true" />
      <iframe v-else-if="wallpaper.kind === 'web' && !releaseWebFrame && !quiet" :key="wallpaper.id" ref="frame" :src="wallpaper.url" tabindex="-1"
        title="桌面壁纸" sandbox="allow-scripts" referrerpolicy="no-referrer" @load="webLoaded" />
      <template v-else-if="scene">
        <img v-if="scene.url && !sceneReady && snapshotId !== scene.id" :key="scene.id" :src="scene.url" alt="" />
        <canvas v-show="snapshotId === scene.id && !sceneReady" :key="scene.id + '-still'" ref="sceneSnapshot" />
        <video :key="scene.id + '-stream'" ref="sceneVideo" class="scene-video" :class="{ ready: sceneReady }" muted playsinline />
      </template>
    </template>
  </div>
</template>

<style scoped>
.desktop-wallpaper { position: fixed; inset: 0; overflow: hidden; background: #080e1a; pointer-events: none; }
.desktop-wallpaper > * { display: block; width: 100%; height: 100%; border: 0; object-fit: cover; }
.scene-video { position: absolute; inset: 0; opacity: 0; }
.scene-video.ready { opacity: 1; }
.desktop-wallpaper::after { content: ''; position: absolute; inset: 0; background: linear-gradient(125deg, #05091138, #05091159); }
</style>
