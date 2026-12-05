<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { cetvia, type ChatContext } from '@/cetvia'
import { chatDraftAbility } from '@/api/chatHandoff'

const emit = defineEmits<{ close: [] }>()
const detail = shallowRef<ChatContext | null>()
const busy = shallowRef(false)
let request = 0
async function load() {
  const generation = ++request
  busy.value = true
  try {
    const picked = chatDraftAbility.value
    const result = await cetvia?.chatContext?.(picked ? { ...picked } : undefined)
    if (request === generation) detail.value = result ?? null
  } catch {
    if (request === generation) detail.value = null
  } finally { if (request === generation) busy.value = false }
}
watch(chatDraftAbility, load, { immediate: true })
const lists = computed(() => [
  { title: '本轮提供给模型', items: detail.value?.confirmed },
  { title: '已开启的能力', items: detail.value?.published },
  { title: '网关已发布的插件', items: detail.value?.plugins },
].filter(group => group.items !== undefined))
</script>

<template>
  <section id="cetvia-chat-context" class="context" aria-labelledby="chat-context-title" @keydown.esc.stop="emit('close')">
    <header>
      <h2 id="chat-context-title">聊天连接详情</h2>
      <button type="button" :disabled="busy" @click="load">刷新</button>
      <button type="button" @click="emit('close')">收起</button>
    </header>
    <p v-if="busy" role="status">正在读取当前连接…</p>
    <template v-if="detail && !busy">
      <dl>
        <div><dt>连接方式</dt><dd>{{ detail.mode }}</dd></div>
        <div><dt>{{ detail.mode === '独立模型' ? '当前模型' : 'DSH 会话' }}</dt><dd>{{ detail.session }}</dd></div>
        <div><dt>{{ detail.personaSource }}</dt><dd>{{ detail.persona }} <router-link v-if="detail.mode !== '独立模型'" to="/persona">查看人格卡</router-link></dd></div>
      </dl>
      <div class="capabilities">
        <div v-for="group in lists" :key="group.title">
          <strong>{{ group.title }}</strong>
          <span>{{ group.items === null ? '暂未取得清单' : group.items?.join('、') || '暂无' }}</span>
        </div>
      </div>
      <p>{{ detail.toolNote }} <router-link to="/funcs">打开功能页</router-link></p>
    </template>
    <p v-else-if="!busy" role="alert">暂时无法读取聊天连接。可以刷新，或到<router-link to="/maint">维护页</router-link>查看通道状态。</p>
  </section>
</template>

<style scoped>
.context { flex: 1 0 100%; max-height: min(38vh, 270px); overflow-y: auto; border-top: 1px solid var(--wc-line); padding: 12px 0 2px; color: var(--wc-ink); font-size: var(--wc-font-sm); }
header { display: flex; align-items: center; gap: 8px; }
h2 { margin: 0 auto 0 0; font-size: 15px; font-weight: 620; }
button { padding: 4px 10px; border: 1px solid var(--wc-line); border-radius: 7px; color: var(--wc-ink); background: var(--wc-control); font: inherit; cursor: pointer; }
button:disabled { opacity: .6; }
dl { display: grid; grid-template-columns: auto minmax(10em, 1.4fr) minmax(9em, 1fr); gap: 8px 20px; margin: 10px 0; }
dt, .context p { color: var(--wc-muted); }
dd { margin: 3px 0 0; overflow-wrap: anywhere; }
.capabilities { display: grid; gap: 5px; }
.capabilities strong { margin-right: 8px; font-weight: 550; }
.capabilities span { overflow-wrap: anywhere; color: var(--wc-ink-2); }
a { color: var(--wc-focus); text-underline-offset: 3px; }
@media (max-width: 680px) { dl { grid-template-columns: 1fr 1fr; } }
</style>
