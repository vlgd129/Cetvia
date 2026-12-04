<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { type CetviaMemoryLevel } from '@/cetvia'
import { localReads, localMemoryKey } from '@/api/panelCache'
import { localMemoryRead, usePanelRead, usePanelRefresh } from '@/api/panelReads'

const route = useRoute()
const { data: snapshot, loading, stale, error, refresh } = usePanelRead(localMemoryKey, localMemoryRead, localReads)
const selected = ref<string>()
const view = computed(() => route.path.endsWith('/star') ? 'star' : route.path.endsWith('/galaxy') ? 'galaxy' : 'flat')
const labels: Record<CetviaMemoryLevel, string> = {
  soul: '人格', user: '用户', project: '项目', fact: '事实', lesson: '经验', topic: '话题', rules: '规则',
}
const levels = Object.keys(labels) as CetviaMemoryLevel[]
const colors = ['#ad9cff', '#79dcd5', '#f6c584', '#8abfff', '#ffa4c0', '#97dbac', '#e2c6fb']
const points = computed(() => (snapshot.value?.items ?? []).map((item, index) => {
  const layer = levels.indexOf(item.level)
  const angle = index * 2.39996
  const radius = 9 + 34 * Math.sqrt(index / Math.max(1, (snapshot.value?.items.length ?? 1) - 1))
  const layerAngle = layer * 2 * Math.PI / levels.length - Math.PI / 2
  const clustered = view.value === 'star'
  return { item, color: colors[layer],
    x: clustered ? 50 + 34 * Math.cos(layerAngle) + Math.sin(angle) * (3 + index % 6) : 50 + Math.cos(angle) * radius,
    y: clustered ? 50 + 31 * Math.sin(layerAngle) + Math.cos(angle) * (3 + index % 6) : 50 + Math.sin(angle) * radius * 0.78 }
}))
const active = computed(() => snapshot.value?.items.find(item => item.id === selected.value))

onMounted(() => void refresh())
usePanelRefresh(() => void refresh(true))
</script>

<template>
  <section class="local-stars">
    <div v-if="stale" class="note" role="status">已过期 · {{ error }}</div>
    <header class="bar">
      <nav aria-label="本机星图视图">
        <router-link to="/starmap?mode=local">平面</router-link>
        <router-link to="/starmap/star">星群</router-link>
        <router-link to="/starmap/galaxy">星系</router-link>
      </nav>
      <button type="button" :disabled="loading" @click="refresh(true)">刷新</button>
    </header>
    <div class="sky" :class="'sky--' + view" aria-label="本机记忆星图">
      <template v-if="snapshot?.enabled && points.length">
        <div v-if="view !== 'flat'" class="orbit" aria-hidden="true"></div>
        <button v-for="point in points" :key="point.item.id" class="star" type="button"
          :style="{ left: point.x + '%', top: point.y + '%', '--star-color': point.color }"
          :aria-label="point.item.title || point.item.content.slice(0, 50)"
          :aria-pressed="selected === point.item.id" @click="selected = point.item.id">
          <span>{{ point.item.title || point.item.content.slice(0, 18) }}</span>
        </button>
      </template>
      <div v-else class="empty" role="status">
        <p>{{ loading ? '正在读取本机记忆…' : snapshot?.enabled ? '星图还没有记忆' : snapshot ? '本机记忆已关闭' : '暂时无法读取本机记忆' }}</p>
        <router-link to="/local-memory">打开本机记忆</router-link>
      </div>
    </div>
    <aside v-if="active && snapshot?.enabled" class="record">
      <b>{{ labels[active.level] }}{{ active.title ? ' · ' + active.title : '' }}</b>
      <p>{{ active.content }}</p>
    </aside>
  </section>
</template>

<style scoped>
.local-stars { max-width: 1160px; margin-inline: auto; color: #e5f1ff; }
.bar, nav { display: flex; gap: 9px; align-items: center; }
.bar { justify-content: space-between; margin-bottom: 10px; }
.bar a, .bar button, .empty a { color: inherit; background: #113150; border: 1px solid #47617d; border-radius: 9px; padding: 7px 13px; font: inherit; text-decoration: none; }
.bar a.router-link-exact-active { background: #2c587d; border-color: #81add2; }
.sky { position: relative; isolation: isolate; overflow: hidden; min-height: 400px; height: min(62vh, 670px); border-radius: 18px; border: 1px solid #365675; background: radial-gradient(ellipse at 48% 52%, #182d58 0%, #0a1931 48%, #050f22 80%); }
.sky--flat { background: radial-gradient(ellipse at 48% 50%, #162947 0%, #071328 70%); }
.sky--galaxy { background: radial-gradient(ellipse at 53% 47%, #35315c 0%, #192b51 31%, #061126 71%); }
.orbit { position: absolute; inset: 13% 15%; border: 1px solid #afccf825; border-radius: 50%; box-shadow: 0 0 45px #a4b9ff14, inset 0 0 55px #a4b9ff18; transform: rotate(-12deg); }
.star { position: absolute; translate: -50% -50%; width: 13px; height: 13px; border-radius: 50%; border: 1px solid #fff8; background: var(--star-color); box-shadow: 0 0 12px var(--star-color); }
.star span { display: none; position: absolute; left: 15px; top: -4px; z-index: 2; white-space: nowrap; pointer-events: none; color: #f2f6ff; background: #14294a; border-radius: 5px; padding: 2px 6px; }
.star:is(:hover, :focus-visible, [aria-pressed='true']) { z-index: 2; }
.star:is(:hover, :focus-visible, [aria-pressed='true']) span { display: block; }
.empty { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 14px; text-align: center; }
.empty p { margin: 0; }
.record { margin-top: 10px; padding: 12px; border: 1px solid #365675; background: #112641; border-radius: 12px; }
.record p { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
