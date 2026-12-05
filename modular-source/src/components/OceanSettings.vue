<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import WallpaperProperties from './WallpaperProperties.vue'
import { flushWallpaperProperties, propertyApiAvailable } from '@/stores/wallpaperProperties'
import {
  chooseWallpaper, currentHour, fullscreenQuietSupported, ocean, quietStatus, resetOcean, resetWallpaper, retryWallpaperScene,
  wallpaper, wallpaperAvailable, wallpaperPending, wallpaperSceneStatus, workshopWallpaperId,
} from '@/stores/appearance'

const props = defineProps<{ open: boolean; focusSection?: string }>()
const emit = defineEmits<{ close: []; focused: [] }>()
watch([() => props.open, () => props.focusSection], async ([open, id]) => {
  if (!open || !id) return
  await nextTick()
  const section = document.getElementById(id)
  if (section) {
    section.tabIndex = -1
    section.scrollIntoView({ block: 'center', behavior: 'instant' })
    section.focus({ preventScroll: true })
  }
  emit('focused')
}, { immediate: true, flush: 'post' })

const wallpaperError = ref('')
const wallpaperLabel = computed(() => wallpaper.value?.name ?? '实时海洋')

async function changeWallpaper(source: 'file' | 'workshop' | 'ocean') {
  wallpaperError.value = ''
  try {
    await flushWallpaperProperties()
    if (source === 'ocean') await resetWallpaper()
    else await chooseWallpaper(source)
  } catch (error) {
    const detail = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : ''
    wallpaperError.value = /[\u3400-\u9fff]/.test(detail) ? detail : '无法更新壁纸，请重试。'
  }
}

const hourLabel = computed(() => {
  const h = Math.floor(ocean.hour) % 24
  const m = Math.round((ocean.hour - Math.floor(ocean.hour)) * 60)
  return `${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
})

const nowLabel = computed(() => {
  const h = currentHour.value
  const hh = Math.floor(h) % 24
  const mm = Math.round((h - Math.floor(h)) * 60)
  return `${String(hh).padStart(2, '0')}:${String(mm % 60).padStart(2, '0')}`
})

</script>

<template>
  <div v-if="props.open" class="mask" @click.self="emit('close')">
    <aside class="drawer" aria-labelledby="appearance-title">
      <header class="dw-head">
        <b id="appearance-title">外观</b>
        <button class="x" type="button" aria-label="关闭外观设置" @click="emit('close')">✕</button>
      </header>

      <div class="dw-body">
        <section aria-labelledby="wallpaper-title">
          <h2 id="wallpaper-title">全局壁纸</h2>
          <p class="wallpaper-name" :title="wallpaperLabel">当前 · {{ wallpaperLabel }}</p>
          <div v-if="wallpaperAvailable" class="wallpaper-actions" :aria-busy="wallpaperPending">
            <button class="btn" type="button" :disabled="wallpaperPending" @click="changeWallpaper('file')">选择图片或视频</button>
            <button class="btn" type="button" :disabled="wallpaperPending" @click="changeWallpaper('workshop')">选择 Workshop 项目</button>
            <button v-if="wallpaper" class="btn wallpaper-reset" type="button" :disabled="wallpaperPending" @click="changeWallpaper('ocean')">使用实时海洋</button>
          </div>
          <p v-if="wallpaperError" class="error" role="alert">{{ wallpaperError }}</p>
          <p v-else-if="wallpaperSceneStatus?.phase === 'loading'" class="hint" role="status">正在通过 Wallpaper Engine 加载场景…</p>
          <p v-else-if="wallpaperSceneStatus?.phase === 'playing'" class="hint" role="status">Wallpaper Engine 场景正在播放</p>
          <p v-else-if="wallpaperSceneStatus?.phase === 'paused'" class="hint" role="status">场景动画已暂停，当前显示静态预览。</p>
          <template v-else-if="wallpaperSceneStatus?.phase === 'error'">
            <p class="error" role="alert">{{ wallpaperSceneStatus.message }}</p>
            <button class="btn" type="button" @click="retryWallpaperScene">重新播放场景</button>
          </template>
          <p v-else-if="wallpaper?.source === 'workshop-preview' && wallpaper.kind === 'image'" class="hint">当前显示静态预览。可重新选择 Workshop 项目以加载支持的动态场景。</p>
        </section>

        <WallpaperProperties v-if="workshopWallpaperId && propertyApiAvailable" :key="workshopWallpaperId" />

        <section aria-labelledby="glass-title">
          <h2 id="glass-title">界面底板</h2>
          <div class="surface-options" role="group" aria-labelledby="glass-title">
            <label><input v-model="ocean.surfaceMode" name="surface-mode" type="radio" value="glass" />毛玻璃</label>
            <label><input v-model="ocean.surfaceMode" name="surface-mode" type="radio" value="transparent" />透明</label>
          </div>
          <div class="row">
            <span id="appearance-interface-motion" class="lab">界面动效</span>
            <button class="sw" :class="{ on: ocean.interfaceMotion }" type="button" role="switch"
              aria-labelledby="appearance-interface-motion" :aria-checked="ocean.interfaceMotion" @click="ocean.interfaceMotion = !ocean.interfaceMotion"><i></i></button>
          </div>
          <template v-if="ocean.surfaceMode === 'glass'">
            <label class="row color-row">
              <span class="lab">色调 <span class="color-value">{{ ocean.glassTint }}</span></span>
              <input v-model="ocean.glassTint" type="color" />
            </label>
            <label class="row">
              <span class="lab">不透明度 {{ Math.round(ocean.glass * 100) }}%</span>
              <input v-model.number="ocean.glass" type="range" min="0.35" max="0.98" step="0.01" />
            </label>
            <label class="row">
              <span class="lab">模糊 {{ ocean.glassBlur }} px</span>
              <input v-model.number="ocean.glassBlur" type="range" min="0" max="32" step="1" />
            </label>
          </template>
        </section>

        <section v-if="fullscreenQuietSupported" aria-labelledby="quiet-title">
          <h2 id="quiet-title">全屏应用</h2>
          <div class="row">
            <span id="appearance-fullscreen-quiet" class="lab">全屏时自动安静</span>
            <button type="button" class="sw" role="switch" :class="{ on: ocean.fullscreenQuiet }"
              aria-labelledby="appearance-fullscreen-quiet" aria-describedby="quiet-description"
              :aria-checked="ocean.fullscreenQuiet" @click="ocean.fullscreenQuiet = !ocean.fullscreenQuiet"><i></i></button>
          </div>
          <p id="quiet-description" class="hint">其他应用全屏时，暂停动态壁纸和星图，收起弹幕与桌面通知。退出全屏后自动恢复。</p>
          <p v-if="ocean.fullscreenQuiet && quietStatus.unavailable" class="error" role="status">全屏检测暂不可用，正在重试。</p>
          <p v-else-if="quietStatus.active" class="hint" role="status">已进入全屏安静模式</p>
        </section>

        <section v-show="!wallpaper" aria-labelledby="ocean-title">
          <h2 id="ocean-title">实时海洋</h2>
          <div class="row">
            <span id="appearance-auto-time" class="lab">跟随真实时间</span>
            <button class="sw" :class="{ on: ocean.autoTime }" type="button" role="switch"
              aria-labelledby="appearance-auto-time" :aria-checked="ocean.autoTime" @click="ocean.autoTime = !ocean.autoTime">
              <i></i>
            </button>
          </div>
          <p class="hint">现在 {{ nowLabel }} · {{ ocean.autoTime ? '跟着系统时钟走' : '手动设定' }}</p>
          <div class="row">
            <span id="appearance-power-save" class="lab">省电模式（降分辨率，最高 24 帧）</span>
            <button class="sw" :class="{ on: ocean.powerSave }" type="button" role="switch"
              aria-labelledby="appearance-power-save" :aria-checked="ocean.powerSave" @click="ocean.powerSave = !ocean.powerSave">
              <i></i>
            </button>
          </div>
          <div class="row">
            <span id="appearance-cycle" class="lab">自动昼夜循环（12 分钟一天）</span>
            <button class="sw" :class="{ on: ocean.cycle }" type="button" role="switch"
              aria-labelledby="appearance-cycle" :aria-checked="ocean.cycle" @click="ocean.cycle = !ocean.cycle">
              <i></i>
            </button>
          </div>
          <label class="row">
            <span class="lab">时刻 {{ hourLabel }}</span>
            <input
              v-model.number="ocean.hour"
              type="range"
              min="0"
              max="24"
              step="0.25"
              :disabled="ocean.autoTime || ocean.cycle"
            />
          </label>
          <label class="row">
            <span class="lab">波浪强度 {{ ocean.wave.toFixed(2) }}</span>
            <input v-model.number="ocean.wave" type="range" min="0.2" max="2.2" step="0.05" />
          </label>
          <label class="row">
            <span class="lab">流动速度 {{ ocean.speed.toFixed(2) }}</span>
            <input v-model.number="ocean.speed" type="range" min="0.2" max="2.5" step="0.05" />
          </label>
          <label class="row">
            <span class="lab">日光强度 {{ ocean.glow.toFixed(2) }}</span>
            <input v-model.number="ocean.glow" type="range" min="0.2" max="2" step="0.05" />
          </label>
        </section>

      </div>
      <footer class="acts">
        <button class="btn" type="button" @click="resetOcean(Boolean(wallpaper))">{{ wallpaper ? '恢复界面默认值' : '恢复默认参数' }}</button>
        <button class="btn primary" type="button" @click="emit('close')">完成</button>
      </footer>
    </aside>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: rgba(3, 12, 24, 0.45);
  z-index: 60;
  display: flex;
  justify-content: flex-end;
}
.drawer {
  width: min(410px, 100%);
  height: 100%;
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  border-left: 1px solid rgba(150, 195, 240, 0.22);
  box-shadow: -14px 0 40px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  color: var(--wc-ink);
}
.dw-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 24px 16px;
  border-bottom: 1px solid rgba(150, 195, 240, 0.18);
}
.dw-head b {
  font-size: 21px;
  font-weight: 600;
}
.x {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--wc-muted);
  font-size: 15px;
  cursor: pointer;
}
.x:hover {
  background: var(--wc-warm);
  color: #fff;
}
.dw-body {
  flex: 1;
  min-height: 0;
  padding: 18px 24px;
  overflow: auto;
}
.dw-body section + section {
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid rgba(150, 195, 240, 0.18);
}
h2 {
  margin: 0;
  color: var(--wc-ink);
  font-size: 15px;
  font-weight: 600;
}
.wallpaper-name {
  margin: 6px 0 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--wc-ink-2);
  font-size: 12px;
}
.wallpaper-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.wallpaper-actions .btn {
  padding-inline: 6px;
}
.wallpaper-reset {
  grid-column: 1 / -1;
}
.surface-options {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  background: var(--wc-control);
  border: 1px solid var(--wc-divider);
  border-radius: 11px;
  margin-top: 10px;
}
.surface-options label {
  justify-content: center;
  padding: 6px 4px;
  border: 1px solid transparent;
  border-radius: 7px;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--wc-ink-2);
  cursor: pointer;
}
.surface-options input {
  width: 13px;
  height: 13px;
  margin: 0;
  accent-color: var(--wc-action);
}
.surface-options label:has(:checked) { border-color: var(--wc-line); background: var(--wc-warm); color: var(--wc-ink); }
.row:has(> .sw) { flex-direction: row; justify-content: space-between; align-items: center; }
.error {
  margin: 8px 0 0;
  color: #ffd2ca;
  font-size: 12px;
}
.row {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 14px 0 4px;
}
.lab {
  font-size: 12.5px;
  color: var(--wc-ink-2);
}
.color-row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}
.color-value {
  margin-left: 4px;
  color: var(--wc-muted);
  font: 11px ui-monospace, monospace;
}
input[type='color'] {
  width: 42px;
  height: 27px;
  padding: 2px;
  border: 1px solid rgba(190, 222, 255, 0.4);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  cursor: pointer;
}
input[type='range'] {
  width: 100%;
  height: 4px;
  appearance: none;
  border-radius: 3px;
  background: rgba(150, 195, 240, 0.28);
  outline: none;
}
input[type='range']::-webkit-slider-thumb {
  appearance: none;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--wc-action);
  border: 1px solid rgba(255, 255, 255, 0.5);
  cursor: pointer;
}
input[type='range']:disabled {
  opacity: 0.45;
}
input:focus-visible,
button:focus-visible {
  outline: 2px solid #bad9ff;
  outline-offset: 3px;
}
.hint {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--wc-muted-2);
}
.sw {
  width: 46px;
  height: 26px;
  border-radius: 14px;
  border: 1px solid rgba(150, 195, 240, 0.3);
  background: rgba(255, 255, 255, 0.08);
  position: relative;
  cursor: pointer;
  align-self: flex-start;
}
.sw i {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #dfeaf6;
  transition: transform .16s;
}
.sw.on {
  background: var(--wc-action);
  border-color: rgba(190, 222, 255, 0.5);
}
.sw.on i {
  transform: translateX(20px);
  background: var(--wc-action-ink);
}
.acts {
  display: flex;
  gap: 10px;
  flex: 0 0 auto;
  border-top: 1px solid var(--wc-divider);
  padding: 14px 24px;
}
.btn {
  flex: 1;
  border: 1px solid rgba(160, 200, 245, 0.32);
  background: rgba(255, 255, 255, 0.07);
  color: var(--wc-ink);
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 12.5px;
  cursor: pointer;
  font-family: inherit;
}
.btn:hover {
  background: rgba(255, 255, 255, 0.14);
}
.btn:disabled {
  opacity: 0.55;
  cursor: wait;
}
.btn.primary {
  background: var(--wc-action);
  border-color: transparent;
  color: var(--wc-action-ink);
  font-weight: 600;
}
:global(:root[data-surface-mode='transparent']) .drawer { text-shadow: var(--wc-text-shadow); }
@media (prefers-reduced-motion: reduce) { .sw i { transition: none; } }
</style>
