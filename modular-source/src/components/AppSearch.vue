<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { cetvia } from '@/cetvia'
import { modelChatSearch, searchNavigation, type SearchResult } from '@/api/appSearch'
import { fullscreenQuietSupported, wallpaper } from '@/stores/appearance'
import { useAuthStore } from '@/stores/auth'
import { isQqPage, qqEnabled } from '@/stores/qqIntegration'

const emit = defineEmits<{ close: []; choose: [result: SearchResult] }>()
const router = useRouter()
const auth = useAuthStore()
const box = ref<HTMLDialogElement>()
const input = ref<HTMLInputElement>()
const query = ref('')
const remote = shallowRef<SearchResult[]>([])
const cursor = ref(0)
const busy = ref(false)
const issue = ref('')
const term = computed(() => query.value.trim().replace(/\s+/gu, ' '))
const staticHits = computed(() => searchNavigation(router.getRoutes().filter(route =>
  qqEnabled.value || !isQqPage(route.path, Boolean(cetvia?.workspaceRead && !auth.loggedIn))), term.value, !!wallpaper.value, fullscreenQuietSupported))
const groups = { page: '页面', setting: '设置', chat: '当前聊天', star: '本机星辰' } as const
const hits = computed(() => [...staticHits.value, ...remote.value])
const selected = computed(() => hits.value[Math.min(cursor.value, hits.value.length - 1)])
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined

watch(term, value => {
  const task = ++generation
  clearTimeout(timer)
  remote.value = []
  issue.value = ''
  cursor.value = 0
  busy.value = Boolean(value && (cetvia?.searchContent || modelChatSearch.value))
  if (!busy.value) return
  timer = setTimeout(async () => {
    const model = modelChatSearch.value
    const localChats = model?.(value)
    const results = await cetvia?.searchContent?.(value, !model).catch(() => null)
    if (task !== generation) return
    busy.value = false
    const chats = localChats ?? results?.chats ?? []
    const stars = results?.stars ?? []
    remote.value = [...chats.map(row => ({ ...row, kind: 'chat' as const })), ...stars.map(row => ({ ...row, kind: 'star' as const }))]
    if (cetvia?.searchContent && !results) issue.value = '暂时无法读取本机内容'
    else if (results?.stars === null) issue.value = '本机星辰暂时无法读取'
    if (results?.chats === null && !model) issue.value += (issue.value ? ' · ' : '') + '当前聊天暂时无法读取'
  }, 150)
})
function move(by: number) {
  if (!hits.value.length) return
  cursor.value = (cursor.value + by + hits.value.length) % hits.value.length
  void nextTick(() => document.getElementById('search-result-' + cursor.value)?.scrollIntoView({ block: 'nearest' }))
}
function enter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    move(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'Enter' && selected.value) {
    event.preventDefault()
    emit('choose', selected.value)
  }
}
function parts(text: string) {
  const index = term.value ? text.toLowerCase().indexOf(term.value.toLowerCase()) : -1
  return index < 0 ? [text] : [text.slice(0, index), text.slice(index, index + term.value.length), text.slice(index + term.value.length)]
}
onMounted(() => { box.value?.showModal(); input.value?.focus() })
onBeforeUnmount(() => { ++generation; clearTimeout(timer); box.value?.close() })
</script>
<template>
  <dialog ref="box" class="search-panel" aria-label="全局搜索" @cancel.prevent="emit('close')" @click="e => { if (e.target === box) emit('close') }">
    <div class="search-sheet">
      <header>
        <span class="lens" aria-hidden="true"></span>
        <input ref="input" v-model="query" type="text" role="combobox" aria-label="全局搜索关键词" aria-controls="app-search-results"
          aria-expanded="true" aria-autocomplete="list" :aria-activedescendant="selected ? 'search-result-' + cursor : undefined" maxlength="128"
          placeholder="搜索页面、设置、消息或星辰…" @keydown="enter" />
        <button type="button" aria-label="关闭搜索" @click="emit('close')"><kbd>Esc</kbd></button>
      </header>
      <div id="app-search-results" class="search-results" role="listbox" aria-label="搜索结果">
        <template v-for="(row, i) in hits" :key="row.kind + ':' + row.key">
          <div v-if="row.kind !== hits[i - 1]?.kind" class="group" role="presentation">{{ groups[row.kind] }}</div>
          <div :id="'search-result-' + i" class="result" role="option" :aria-selected="selected === row" @pointermove="cursor = i" @click="emit('choose', row)">
            <span class="result-icon" aria-hidden="true" :data-kind="row.kind">{{ { page:'▤', setting:'☷', chat:'◌', star:'✧' }[row.kind] }}</span>
            <div class="result-copy"><strong><template v-for="(piece,j) in parts(row.title)" :key="j"><mark v-if="j===1">{{ piece }}</mark><template v-else>{{ piece }}</template></template></strong>
              <p v-if="row.detail"><template v-for="(piece,j) in parts(row.detail)" :key="j"><mark v-if="j===1">{{ piece }}</mark><template v-else>{{ piece }}</template></template></p>
            </div>
            <span class="open-arrow" aria-hidden="true">↵</span>
          </div>
        </template>
      </div>
      <div v-if="busy || issue || !hits.length" class="search-status" role="status">{{ busy ? '正在查找…' : issue || '没有找到匹配结果' }}</div>
      <footer><span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 打开</span></footer>
    </div>
  </dialog>
</template>
<style scoped>
.search-panel{background:transparent;color:var(--wc-ink);padding:0;border:0;width:min(600px,calc(100vw - 32px));margin:clamp(35px,13vh,125px) auto auto;overflow:visible;font-family:inherit}
.search-panel::backdrop{background:rgb(2 10 18 / .57)}
.search-sheet{display:flex;flex-direction:column;max-height:min(65vh,610px);background:linear-gradient(130deg,#172e38,#101e2b 75%);border:1px solid #536571;border-radius:20px;box-shadow:0 25px 90px #0008;overflow:hidden}
header,footer,.result{display:flex;align-items:center}
header{gap:15px;padding:17px 19px;border-bottom:1px solid var(--wc-line)}
.lens{position:relative;width:15px;height:15px;border:1.6px solid currentColor;border-radius:50%;color:var(--wc-focus);flex-shrink:0}
.lens::after{content:'';position:absolute;bottom:-4px;right:-3px;background:currentColor;width:7px;height:1.5px;transform:rotate(48deg)}
input{min-width:0;flex:1;background:transparent;color:var(--wc-ink);border:0;outline:0;font:500 17px/1.5 var(--wc-font-ui)}
input::placeholder,.group,footer,.search-status{color:var(--wc-muted)}
header button{background:transparent;border:0;cursor:pointer;color:var(--wc-ink-2)}
kbd{font:500 11px/1.4 var(--wc-font-ui);border:1px solid var(--wc-line);border-radius:4px;padding:1px 5px}
.search-results{overflow:auto;min-height:0;padding:0 9px 5px;overscroll-behavior:contain}
.group{font-size:11px;letter-spacing:.08em;margin:12px 12px 5px}
.result{position:relative;cursor:pointer;padding:7px 11px;border:1px solid transparent;border-radius:10px;gap:12px}
.result[aria-selected=true]{background:rgb(148 215 204 / .12);border-color:rgb(148 215 204 / .28)}
.result-icon{width:24px;text-align:center;color:#bcd7d4;font:21px/1 'Segoe UI Symbol',sans-serif}
.result-icon[data-kind=star]{color:#eace98}
.result-copy{min-width:0;flex:1}
.result-copy strong{display:block;color:var(--wc-ink);font-weight:550;font-size:14px}
.result-copy p{margin:1px 0 0;color:var(--wc-ink-2);font-size:12px}
.result-copy strong,.result-copy p{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
mark{background:none;color:#b9f1dc;font-weight:650}
.open-arrow{visibility:hidden;color:var(--wc-focus)}
.result[aria-selected=true] .open-arrow{visibility:visible}
footer,.search-status{padding:9px 20px;font-size:12px}
footer{gap:15px;border-top:1px solid var(--wc-line);font-size:11px}
</style>
