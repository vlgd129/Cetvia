<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import AppCard from '@/components/AppCard.vue'
import { localReads, localMemoryKey } from '@/api/panelCache'
import { invalidateLocalMemory, localMemoryRead, usePanelRefresh } from '@/api/panelReads'
import { cetvia, type CetviaMemoryLevel, type CetviaMemorySnapshot } from '@/cetvia'

type LayerFilter = 'all' | CetviaMemoryLevel
type Action = 'read' | 'toggle' | 'save'
type Row = CetviaMemorySnapshot['items'][number] & { project?: string | null }

const layerLabels: Record<CetviaMemoryLevel, string> = {
  soul: '角色',
  user: '关于你',
  project: '项目',
  fact: '事实',
  lesson: '经验',
  topic: '话题',
  rules: '规则',
}
const layers = Object.keys(layerLabels) as CetviaMemoryLevel[]
const filters: LayerFilter[] = ['all', ...layers]
const contentLimit = 4000
const projectLimit = 128
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

const snapshot = shallowRef<CetviaMemorySnapshot | null>(localReads.view<CetviaMemorySnapshot>(localMemoryKey).value.data ?? null)
const action = ref<Action | null>(null)
const activeFilter = ref<LayerFilter>('all')
const layer = ref<CetviaMemoryLevel>('fact')
const content = ref('')
const project = ref('')
const notice = ref('')
const failed = ref(false)
let alive = true

const ready = computed(() => snapshot.value?.enabled === true)
const listed = computed((): Row[] => {
  const rows = ready.value ? snapshot.value?.items ?? [] : []
  return activeFilter.value === 'all' ? rows : rows.filter(row => row.level === activeFilter.value)
})
const shownCount = computed(() => activeFilter.value === 'all'
  ? snapshot.value?.count ?? 0 : snapshot.value?.counts[activeFilter.value] ?? 0)
const canSave = computed(() => ready.value && !action.value &&
  content.value.trim().length > 0 && content.value.length <= contentLimit &&
  (layer.value !== 'project' || (project.value.trim().length > 0 && project.value.length <= projectLimit)))

function label(filter: LayerFilter) {
  return filter === 'all' ? '全部' : layerLabels[filter]
}

function total(filter: LayerFilter) {
  return filter === 'all' ? snapshot.value?.count ?? 0 : snapshot.value?.counts[filter] ?? 0
}

function timeLabel(value: number) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? dateFormat.format(date) : null
}

function begin(next: Action) {
  if (action.value) return false
  action.value = next
  notice.value = ''
  failed.value = false
  return true
}

function report(message: string, isError = false) {
  notice.value = message
  failed.value = isError
}

async function readMemory(force = false) {
  const result = await localReads.load(localMemoryKey, localMemoryRead, force)
  if (alive && result.data) snapshot.value = result.data
  return Boolean(result.data && !result.error)
}

async function reload(force = true) {
  if (!begin('read')) return
  try {
    if (!(await readMemory(force)) && alive) report((snapshot.value ? '已过期 · ' : '') + '暂时无法读取本机记忆。', true)
  } catch {
    if (alive) report('暂时无法读取本机记忆。', true)
  } finally {
    if (alive) action.value = null
  }
}

async function toggleMemory() {
  if (!snapshot.value || !begin('toggle')) return
  const target = !ready.value
  const toggleError = target ? '暂时无法启用本机记忆。' : '暂时无法关闭本机记忆。'
  try {
    const result = await cetvia?.memoryEnabled?.(target)
    if (result) {
      if (result.enabled) invalidateLocalMemory()
      else localReads.set(localMemoryKey, { ...result, items: [] })
    }
    if (!alive) return
    if (!result) {
      report(toggleError, true)
      return
    }
    snapshot.value = { ...result, items: [] }
    if (!result.enabled) {
      report('本机记忆已关闭，原有记录已隐藏。')
      return
    }
    try {
      if (!(await readMemory()) && alive) report('本机记忆已启用，记录暂时读不到。请点击刷新。', true)
      else if (alive) report('本机记忆已启用。')
    } catch {
      if (alive) report('本机记忆已启用，记录暂时读不到。请点击刷新。', true)
    }
  } catch {
    if (alive) report(toggleError, true)
  } finally {
    if (alive) action.value = null
  }
}

async function remember() {
  if (!canSave.value || !begin('save')) return
  const selected = layer.value
  const entry = {
    level: selected,
    content: content.value.trim(),
    ...(selected === 'project' ? { project: project.value.trim() } : {}),
  }
  try {
    const saved = await cetvia?.memoryRemember?.(entry)
    if (saved) invalidateLocalMemory()
    if (!alive) return
    if (!saved) {
      report('这条记忆暂时无法保存，输入内容已保留。', true)
      return
    }
    content.value = ''
    project.value = ''
    if (activeFilter.value !== 'all') activeFilter.value = selected
    try {
      if (!(await readMemory()) && alive) report('记忆已保存，列表暂时读不到。请点击刷新。', true)
      else if (alive) report('记忆已保存。')
    } catch {
      if (alive) report('记忆已保存，列表暂时读不到。请点击刷新。', true)
    }
  } catch {
    if (alive) report('暂时无法确认保存结果。输入已保留，请先刷新列表。', true)
  } finally {
    if (alive) action.value = null
  }
}

onMounted(() => {
  if (cetvia?.memoryList) void reload(false)
})
onActivated(() => { if (cetvia?.memoryList) void reload(false) })

usePanelRefresh(() => void reload())
onBeforeUnmount(() => { alive = false })
</script>

<template>
  <div class="memory-page">
    <AppCard title="本机记忆">
      <div class="memory-toolbar">
        <span class="memory-state" :data-enabled="ready" role="status">
          {{ snapshot ? (ready ? '已启用' : '已关闭') : action === 'read' ? '正在读取…' : '状态未知' }}
        </span>
        <div class="actions">
          <RouterLink class="button" to="/starmap?mode=local">打开记忆星图</RouterLink>
          <button v-if="cetvia?.memoryList" class="button" type="button" :disabled="Boolean(action)" @click="reload()">
            {{ action === 'read' ? '正在读取…' : '刷新' }}
          </button>
          <button v-if="snapshot" class="button primary" type="button" :disabled="Boolean(action)" @click="toggleMemory">
            {{ action === 'toggle' ? '正在更新…' : ready ? '关闭本机记忆' : '启用本机记忆' }}
          </button>
        </div>
      </div>
      <p v-if="!cetvia?.memoryList" class="muted">请在 Cetvia 桌面应用中使用本机记忆。</p>
      <template v-else>
        <p class="muted">
          本机记忆默认关闭。启用后可以手动保存和浏览，关闭后原有记录会隐藏，再次启用后可查看。
        </p>
        <p class="muted">这些记录用来在本机记忆页和记忆星图浏览。</p>
      </template>
      <p class="muted">空白角色模板位于安装目录的 <code>local\roles\默认角色.md</code>。</p>
      <p v-if="notice" class="notice" :class="{ failed }" role="status">{{ notice }}</p>
    </AppCard>

    <AppCard v-if="ready" title="添加本机记忆">
      <form class="memory-form" @submit.prevent="remember">
        <div class="field-grid">
          <label class="field" for="local-memory-layer">
            分类
            <select id="local-memory-layer" v-model="layer" :disabled="Boolean(action)">
              <option v-for="item in layers" :key="item" :value="item">{{ label(item) }}</option>
            </select>
          </label>
          <label v-if="layer === 'project'" class="field" for="local-memory-project">
            项目名称
            <input id="local-memory-project" v-model="project" :maxlength="projectLimit" :disabled="Boolean(action)" required>
          </label>
        </div>
        <label class="field" for="local-memory-content">
          记忆内容
          <textarea id="local-memory-content" v-model="content" rows="4" :maxlength="contentLimit"
            :disabled="Boolean(action)" required />
        </label>
        <div class="form-actions">
          <button class="button primary" type="submit" :disabled="!canSave">
            {{ action === 'save' ? '正在保存…' : '保存记忆' }}
          </button>
        </div>
      </form>
    </AppCard>

    <AppCard v-if="ready" title="已保存的记忆" :hint="'共 ' + (snapshot?.count ?? 0) + ' 条'">
      <div class="layers" role="group" aria-label="按分类查看记忆">
        <button v-for="item in filters" :key="item" class="button" type="button"
          :aria-pressed="activeFilter === item" @click="activeFilter = item">
          {{ label(item) }} <span class="count">{{ total(item) }}</span>
        </button>
      </div>
      <p v-if="shownCount > listed.length" class="muted">
        当前列表仅包含最近 {{ snapshot?.items.length ?? 0 }} 条记忆，此分类显示 {{ listed.length }} 条。
      </p>
      <ol v-if="listed.length" class="memory-list">
        <li v-for="item in listed" :key="item.level + ':' + item.id" class="memory-entry">
          <header class="entry-header">
            <strong>{{ item.title || label(item.level) }}</strong>
            <span v-if="item.project" class="muted entry-project">{{ item.project }}</span>
            <time v-if="timeLabel(item.createdAt)" class="muted" :datetime="new Date(item.createdAt).toISOString()">
              {{ timeLabel(item.createdAt) }}
            </time>
          </header>
          <p>{{ item.content }}</p>
        </li>
      </ol>
      <p v-else class="muted list-empty">
        {{ action === 'read' || action === 'toggle' ? '正在读取记忆…' : shownCount ? '最近的记忆中没有这一类。' : '这里还没有记忆。' }}
      </p>
    </AppCard>
  </div>
</template>

<style scoped>
.memory-page { max-width: 1040px; color: var(--wc-ink); }
.memory-toolbar, .actions, .layers, .form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.memory-toolbar { justify-content: space-between; padding-top: 10px; }
.memory-state {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 3px 11px;
  color: var(--wc-ink-2);
  background: rgba(5, 27, 48, .38);
  border: 1px solid var(--wc-line);
  border-radius: 99px;
  font-size: var(--wc-font-sm);
  font-weight: 650;
}
.memory-state::before { width: 6px; height: 6px; border-radius: 50%; background: currentColor; content: ''; }
.memory-state[data-enabled="true"] { color: var(--wc-ok); }
.muted { margin: 7px 0 0; color: var(--wc-ink-2); font-size: var(--wc-font-sm); overflow-wrap: anywhere; }
.notice { margin: 8px 0 0; font-size: var(--wc-font-md); }
.notice.failed { color: var(--wc-warn); }
code { color: var(--wc-ink); user-select: all; }
.memory-form { display: grid; gap: 10px; padding: 9px 0 3px; }
.field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); gap: 10px; }
.field { display: grid; gap: 5px; min-width: 0; font-size: var(--wc-font-md); }
.button, .field input, .field select, .field textarea {
  min-height: 34px;
  padding: 5px 10px;
  border: 1px solid rgba(160, 200, 245, .38);
  border-radius: var(--wc-radius-sm);
  background: rgba(8, 34, 62, .45);
  color: var(--wc-ink);
  font: inherit;
  font-size: var(--wc-font-sm);
}
.button { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; text-decoration: none; }
.button:hover:not(:disabled) { background: var(--wc-warm); }
.button.primary, .button[aria-pressed="true"] { background: #28578e; border-color: #86abd7; }
.button:disabled { opacity: .58; cursor: default; }
.button:focus-visible, .field :focus-visible { outline: 2px solid #aed3ff; outline-offset: 2px; }
.field input, .field select, .field textarea { width: 100%; }
.field select { color-scheme: dark; }
.field textarea { min-height: 88px; resize: vertical; }
.layers { padding-top: 8px; }
.count { color: var(--wc-ink-2); font-variant-numeric: tabular-nums; }
.memory-list { display: grid; gap: 7px; margin: 10px 0 2px; padding: 0; list-style: none; }
.memory-entry { padding: 9px 11px; border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm); background: rgba(6, 34, 63, .28); }
.entry-header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 9px; font-size: var(--wc-font-md); overflow-wrap: anywhere; }
.entry-header .muted { margin: 0; }
.entry-header time { margin-left: auto; }
.memory-entry p { margin: 6px 0 0; font-size: var(--wc-font-md); white-space: pre-wrap; overflow-wrap: anywhere; }
.list-empty { padding-bottom: 4px; }
</style>
