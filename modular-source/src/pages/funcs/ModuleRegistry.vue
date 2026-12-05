<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onBeforeUnmount, ref } from 'vue'
import { usePanelRefresh } from '@/api/panelReads'
import ModuleCreate from './ModuleCreate.vue'
import ModuleDetail from './ModuleDetail.vue'
import { failure, modelEligible, sources, statuses, tool, type Lifecycle, type ModuleCard, type ModuleInstallation,
  type ModuleCreation, type Registry, type Mode, type TrashModule } from './registryModel'

const props = defineProps<{ manage?: boolean }>()

const modules = ref<ModuleCard[]>([])
const query = ref('')
const sourceFilter = ref<'all' | ModuleCard['source']>('all')
const selected = ref('')
const card = computed(() => modules.value.find(item => item.id === selected.value))
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return modules.value.filter(item => {
    if (sourceFilter.value !== 'all' && item.source !== sourceFilter.value) return false
    const searchable = [item.name, item.id, item.description, ...item.actions.map(action => action.label)]
    return searchable.some(value => value.toLowerCase().includes(term))
  })
})
const connected = ref(false)
const loading = ref(false)
const managing = ref(false)
const error = ref('')
const managementError = ref('')
const trashError = ref('')
const trash = ref<TrashModule[]>([])
const externalError = ref('')
const notice = ref('')
const settingsError = ref('')
const settingsLoading = ref(false)
const mode = ref<Mode>('bundled')
const preferredMode = ref<Mode>('bundled')
const externalGateway = ref('http://127.0.0.1:3342')
const showSettings = ref(false)
const creating = ref(false)
const createLoading = ref(false)
const createError = ref('')
const importing = ref(false)
const importButton = ref<HTMLButtonElement>()
const packageOption = ref<HTMLButtonElement>()
const createButton = ref<HTMLButtonElement>()
const backButton = ref<HTMLButtonElement>()
const actionsDisabled = computed(() => !connected.value || loading.value || managing.value)
let active = false
let sequence = 0

function lastCall(card: ModuleCard) {
  if (!card.lastCall?.ts) return '尚无调用'
  const time = new Date(card.lastCall.ts)
  return Number.isFinite(time.valueOf()) ? '最近调用 ' + time.toLocaleString('zh-CN', { hour12: false }) : '尚无调用'
}
async function settings() {
  const revision = sequence
  settingsLoading.value = true
  try {
    const result = await tool<{toolsMode: Mode; externalGateway: string}>('settings')
    if (!active || revision !== sequence) return
    mode.value = result.toolsMode
    if (!showSettings.value) {
      preferredMode.value = result.toolsMode
      externalGateway.value = result.externalGateway || 'http://127.0.0.1:3342'
    }
    settingsError.value = ''
  } catch (e) { if (active && revision === sequence) settingsError.value = failure(e) }
  finally { settingsLoading.value = false }
}
async function load(op: 'registry' | 'rescan' | 'start' | 'mode' = 'registry', input?: Record<string, unknown>) {
  const run = ++sequence
  if (op === 'mode' || op === 'rescan') selected.value = ''
  loading.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await tool<Registry>(op, input)
    if (!active || run !== sequence) return
    modules.value = result.modules
    externalError.value = result.externalError || ''
    connected.value = true
    if (result.mode) {
      mode.value = result.mode
      if (!showSettings.value || op === 'mode') preferredMode.value = result.mode
    }
    if (!card.value) selected.value = ''
    if (op === 'mode') showSettings.value = false
    if (op === 'rescan') notice.value = '扫描完成，共 ' + result.modules.length + ' 个模块。'
    if (props.manage) void loadTrash(run)
  } catch (e) {
    if (!active || run !== sequence) return
    connected.value = false
    modules.value = []
    selected.value = ''
    error.value = failure(e)
    if (op === 'mode') await settings()
  } finally { if (run === sequence) loading.value = false }
}
function activate() {
  if (active) return
  active = true
  void load()
  void settings()
}
function leave() { active = false; sequence++; selected.value = ''; loading.value = importing.value = false }
async function directory() {
  try { await tool('directory'); notice.value = '已打开用户模块目录。' }
  catch (e) { notice.value = failure(e) }
}
async function loadTrash(revision = sequence) {
  trashError.value = ''
  try {
    const result = await tool<Lifecycle>('lifecycle')
    if (active && revision === sequence) trash.value = result.trash
  } catch (e) {
    if (active && revision === sequence) {
      trash.value = []
      trashError.value = failure(e)
    }
  }
}
async function openModule(id: string) {
  selected.value = id
  await nextTick()
  backButton.value?.focus?.()
}
async function toggleImport() {
  importing.value = !importing.value
  if (importing.value) {
    await nextTick()
    packageOption.value?.focus?.()
  }
}
async function closeImport() {
  importing.value = false
  await nextTick()
  importButton.value?.focus?.()
}
function openCreate() {
  importing.value = false
  createError.value = ''
  selected.value = ''
  creating.value = true
}
async function cancelCreate() {
  creating.value = false
  await nextTick()
  createButton.value?.focus?.()
}
async function showInstalled(result: ModuleInstallation, verb: string) {
  await load()
  if (!active) return
  const module = modules.value.find(item => item.id === result.id) ?? result.module
  const message = '已' + verb + '「' + module.name + '」。'
  if (!connected.value) {
    notice.value = message + '重新连接后可查看详情。'
    return
  }
  if (!modules.value.some(item => item.id === result.id)) modules.value = [...modules.value, module]
  await openModule(result.id)
  let next = ''
  if (module.enabled === false || module.status === 'disabled') next = '请在详情中启用。'
  else if (!module.authorized) next = '请在详情中授权。'
  else if (module.status === 'unconfigured') next = '还需保存必填设置。'
  else if (module.status !== 'ok') next = '请查看模块详情。'
  else if (modelEligible(module)) next = '伙伴可在聊天中调用。'
  else if (module.actions.length) next = '可在功能页调用。'
  notice.value = message + next
}
async function install(source: 'file' | 'directory') {
  if (actionsDisabled.value) return
  importing.value = false
  managing.value = true
  managementError.value = notice.value = ''
  try {
    const result = await tool<ModuleInstallation | false>('install', { source })
    if (result && active) await showInstalled(result, result.replaced ? '更新' : '安装')
  } catch (e) { if (active) managementError.value = failure(e) }
  finally {
    managing.value = false
    if (!selected.value && active) {
      await nextTick()
      importButton.value?.focus?.()
    }
  }
}
async function create(input: ModuleCreation) {
  if (!creating.value || actionsDisabled.value) return
  createLoading.value = managing.value = true
  createError.value = notice.value = ''
  try {
    const result = await tool<ModuleInstallation>('create', input)
    creating.value = false
    if (active) await showInstalled(result, '创建并安装')
  } catch (e) { createError.value = failure(e) }
  finally { createLoading.value = managing.value = false }
}
async function restore(item: TrashModule) {
  if (!connected.value || managing.value || !item.restorable) return
  managing.value = true
  managementError.value = ''
  notice.value = ''
  try {
    if (await tool('restore', { trashId: item.trashId }) === false || !active) return
    await load()
    if (active && connected.value) {
      await openModule(item.id)
      notice.value = `已恢复「${item.name}」。请在详情中确认授权。`
    }
  } catch (e) { if (active) managementError.value = failure(e) }
  finally { managing.value = false }
}
async function moduleChanged(message?: string) {
  await load()
  if (active && message) notice.value = message
}
onMounted(activate)
onActivated(activate)
onDeactivated(leave)
onBeforeUnmount(leave)
usePanelRefresh(() => {
  if (loading.value || managing.value) return
  void load()
  void settings()
})
</script>

<template>
  <section class="tool-registry" :aria-label="manage ? '本机能力插件' : '功能模块'">
    <header class="tool-surface catalog-header">
      <div class="catalog-sky" aria-hidden="true"><i></i></div>
      <div>
        <h2>{{ manage ? '功能库' : '功能模块' }}</h2>
        <p v-if="manage" class="tool-note">创建自己的功能，或安装已有的模块。</p>
      </div>
      <div class="catalog-actions">
        <template v-if="manage">
          <div class="import-control">
            <button ref="importButton" type="button" class="tool-button" :disabled="actionsDisabled || creating"
              :aria-expanded="importing" aria-controls="module-import-menu" @click="toggleImport">导入功能</button>
            <div v-if="importing" id="module-import-menu" class="tool-surface import-options" @keydown.esc.prevent="closeImport">
              <button ref="packageOption" type="button" class="tool-button" @click="install('file')">安装模块（.cetmod）</button>
              <button type="button" class="tool-button" @click="install('directory')">从文件夹安装</button>
            </div>
          </div>
          <button ref="createButton" type="button" class="tool-button primary" :disabled="actionsDisabled || creating" @click="openCreate">＋ 创建功能</button>
        </template>
        <button type="button" class="tool-button subtle" :aria-expanded="showSettings" :disabled="settingsLoading || creating"
          @click="showSettings = !showSettings">服务设置</button>
      </div>
    </header>
    <form v-if="showSettings && !creating" class="tool-surface settings" @submit.prevent="load('mode', { toolsMode: preferredMode, externalGateway })">
      <label>能力服务<select v-model="preferredMode"><option value="bundled">内置网关</option><option value="external">本机网关</option></select></label>
      <label v-if="preferredMode === 'external'">网关地址<input v-model.trim="externalGateway" required placeholder="http://127.0.0.1:3342"></label>
      <button class="tool-button" type="submit" :disabled="loading || managing">应用设置</button>
      <p v-if="settingsError" role="alert">{{ settingsError }}</p>
    </form>
    <ModuleCreate v-if="creating" :busy="createLoading" :disabled="actionsDisabled" :server-error="createError" @submit="create" @cancel="cancelCreate" />
    <p v-if="notice" role="status" class="tool-note">{{ notice }}</p>
    <p v-if="managementError" role="alert" class="tool-error">{{ managementError }}</p>
    <p v-if="connected && externalError" role="alert" class="tool-error">{{ externalError }}</p>
    <div v-if="!connected" class="tool-surface service-fallback" aria-live="polite">
      <span v-if="loading">正在读取模块…</span>
      <template v-else>
        <strong>能力服务未启动或无法连接</strong>
        <p class="tool-note">{{ error }}</p>
        <div class="detail-actions">
          <button type="button" class="tool-button" @click="load('start')">{{ mode === 'external' ? '重新连接' : '启动能力服务' }}</button>
          <button type="button" class="tool-button" @click="directory">打开模块目录</button>
        </div>
      </template>
    </div>
    <template v-else-if="!creating && card">
      <button ref="backButton" type="button" class="tool-button back" @click="selected = ''">‹ 返回模块列表</button>
      <ModuleDetail :key="card.id + card.fingerprint" :card="card" :manage="manage" @changed="moduleChanged" />
    </template>
    <template v-else-if="!creating">
      <div class="tool-bar catalog-tools">
        <input v-model="query" type="search" aria-label="搜索功能" placeholder="搜索名称、用途或 ID">
        <select v-if="manage" v-model="sourceFilter" aria-label="按来源筛选">
          <option value="all">全部来源</option>
          <option v-for="(label, value) in sources" :key="value" :value="value">{{ label }}</option>
        </select>
        <button type="button" class="tool-button" :disabled="loading || managing" @click="load('rescan')">重新扫描</button>
        <button type="button" class="tool-button" @click="directory">打开模块目录</button>
      </div>
      <div v-if="visible.length" class="module-grid" aria-label="模块列表">
        <button v-for="item in visible" :key="item.id" type="button" class="tool-surface module-card catalog-card"
          :data-state="item.status" @click="openModule(item.id)">
          <span class="module-heading"><span class="module-icon" aria-hidden="true">{{ item.icon }}</span><strong>{{ item.name }}</strong><small class="source">{{ sources[item.source] }}</small></span>
          <span class="module-id">{{ item.id }}</span>
          <span v-if="item.description" class="module-summary">{{ item.description }}</span>
          <span class="module-foot">
            <span class="status" :data-state="item.status === 'ok' && !item.authorized ? 'unauthorized' : item.status">{{ item.status === 'ok' && !item.authorized ? '待授权' : statuses[item.status] }}</span>
            <span v-if="item.apiVersion !== 1" class="update">待更新</span>
            <small v-else>{{ lastCall(item) }}</small>
          </span>
        </button>
      </div>
      <div v-else class="tool-surface catalog-empty">
        <p>{{ query.trim() || sourceFilter !== 'all' ? '没有找到匹配的功能。' : '功能库还是空的。' }}</p>
        <button v-if="query.trim() || sourceFilter !== 'all'" class="tool-button" type="button"
          @click="query = ''; sourceFilter = 'all'">清除筛选</button>
      </div>
    </template>
    <p v-if="manage && connected && !creating && trashError" class="tool-error" role="alert">{{ trashError }}
      <button type="button" class="tool-button" @click="loadTrash()">重读回收站</button>
    </p>
    <details v-if="manage && connected && !creating && trash.length" class="tool-surface ability-archive">
      <summary>插件回收站 · {{ trash.length }}</summary>
      <ul class="ability-list">
        <li v-for="item in trash" :key="item.trashId">
          <span><strong>{{ item.name }}</strong> <small>{{ item.version }} · {{ item.reason === 'replaced' ? '已替换' : '已卸载' }}</small></span>
          <button v-if="item.restorable" type="button" class="tool-button" :disabled="managing || loading"
            :aria-label="'恢复 ' + item.name" @click="restore(item)">恢复</button>
        </li>
      </ul>
    </details>
  </section>
</template>

<style src="./modules.css"></style>


