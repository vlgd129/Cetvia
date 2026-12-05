<script setup lang="ts">
import { nextTick, onActivated, onDeactivated, ref, type VNode } from 'vue'

defineProps<{ view: VNode; page: string }>()
const surface = ref<HTMLElement>()
// KeepAlive retains the component and its inputs. Remember each scroll container
// too: Chromium may reset offsets while moving detached nodes back into the DOM.
const positions = new Map<HTMLElement, { top: number; left: number }>()
let restoring = false
let active = false

function rememberScroll(event: Event) {
  if (!active || restoring || !surface.value?.isConnected || !(event.target instanceof HTMLElement)) return
  positions.set(event.target, { top: event.target.scrollTop, left: event.target.scrollLeft })
}

onActivated(async () => {
  active = true
  restoring = true
  await nextTick()
  for (const [element, position] of positions) {
    if (!surface.value?.contains(element) && element !== surface.value) {
      positions.delete(element)
      continue
    }
    element.scrollTop = position.top
    element.scrollLeft = position.left
  }
  restoring = false
})
onDeactivated(() => { active = false })
</script>

<template>
  <section ref="surface" class="route-panel" :class="{ 'route-panel--chat': page === '/chat' }"
    :data-page="page" @scroll.capture="rememberScroll">
    <component :is="view" />
  </section>
</template>

<style scoped>
.route-panel { flex: 1; min-height: 0; overflow: auto; padding: 20px var(--wc-content-gutter) 42px; }
.route-panel--chat { padding: 0; overflow: hidden; }
@media (prefers-reduced-motion: no-preference) {
  :root[data-interface-motion='on'] .route-panel:not(.route-panel--chat) > * {
    animation: page-appear 240ms cubic-bezier(.18,.7,.25,1);
  }
}
@keyframes page-appear {
  from { opacity: .68; transform: translateY(5px); }
  to { opacity: 1; transform: none; }
}
</style>
