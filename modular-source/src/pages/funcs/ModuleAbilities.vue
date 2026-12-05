<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { apiClient } from '@/api/client'
import { usePanelRefresh } from '@/api/panelReads'
import { qqEnabled } from '@/stores/qqIntegration'
import BridgeFeatures from './BridgeFeatures.vue'
import ModuleRegistry from './ModuleRegistry.vue'
import ToolPurposeList from './ToolPurposeList.vue'
import AbilityTryButton from './AbilityTryButton.vue'
import { bridgeToolDescriptions } from './bridgeToolDescriptions'
import { failure, tool, type ToolPurpose } from './registryModel'

const props = defineProps<{ bridgeConnected: boolean; bridgeConnecting?: boolean }>()

interface Ability {
  id: string
  name: string
  tools: string[]
  risk: 'low' | 'medium' | 'high'
  enabled: boolean
  installed: boolean
  nativeCount?: number
  status?: 'ok' | 'error'
  blockedToday?: number | null
  blocked24h?: number | null
  lastCallAt?: string | null
  lastError: Pick<AuditEntry, 'at' | 'tool' | 'message'> | null
}
interface AuditEntry { at: string; tool: string; moduleId: string; message: string }

const risks = { low: '低', medium: '中', high: '高' }
const examples: Record<string, string> = {
  douyin: '帮我在抖音找两条拍到鲸鱼的视频，附上作品标题和链接。',
  bili_read: '帮我在哔哩哔哩搜一下鲸鱼，推荐两条视频。',
  chat: '帮我看看 QQ 最近有哪些未读消息。',
  admin: '帮我检查一下 QQ 连接状态。',
  memory: '帮我找找我们之前聊到鲸鱼的记忆。',
  persona: '帮我看看你最近记录的心情。',
}
const icons: Record<string, string> = {
  chat: '💬', sticker: '🙂', voice: '🎙', image: '📷', music: '♪', douyin: '♫',
  bili_read: '▶', bili_write: '✎', pc: '▣', vts: '◈', memory: '📖',
  persona: '♡', media: '♫', draw: '✦', admin: '⚙',
}
const modules = ref<Ability[]>([])
const blockedToday = ref<number | null>(null)
const blocked24h = ref<number | null>(null)
const audit = ref<AuditEntry[]>([])
const query = ref('')
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const auditError = ref('')
const auditLoading = ref(false)
const showAudit = ref(false)
const behaviorOpened = ref(false)
const legacyBridge = ref(false)
const isLocal = ref(false)
const notice = ref('')
const confirming = ref<string>()
const active = ref(true)
let revision = 0

function bridgePurpose(id: string): ToolPurpose {
  if (Object.hasOwn(bridgeToolDescriptions, id)) return { id, ...bridgeToolDescriptions[id] }
  return { id, title: id, description: '当前桥接版本尚未提供此工具的中文说明。' }
}

const installed = computed(() => modules.value.filter(item => item.installed))
const uninstalled = computed(() => modules.value.filter(item => !item.installed))
const enabledCount = computed(() => installed.value.filter(item => item.enabled).length)
const totalTools = computed(() => new Set(modules.value.flatMap(item => item.tools)).size)
const searchTerm = computed(() => searchable(query.value))
const visible = computed(() => modules.value.flatMap(item => {
  const tools = item.tools.map(bridgePurpose)
  const term = searchTerm.value
  if (!term || [item.name, item.id].some(word => searchable(word).includes(term))) return [{ item, tools }]
  const matches = tools.filter(tool => [tool.title, tool.description, tool.id].some(text => searchable(text).includes(term)))
  return matches.length ? [{ item, tools: matches }] : []
}))
const visibleInstalled = computed(() => visible.value.filter(({ item }) => item.installed))
const visibleUninstalled = computed(() => visible.value.filter(({ item }) => !item.installed))

function searchable(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
}
function verifiedCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}
function blockedLabel(today: unknown, recent: unknown) {
  const todayCount = verifiedCount(today), recentCount = verifiedCount(recent)
  if (todayCount !== null) return '今日被挡 ' + todayCount + ' 次'
  return recentCount === null ? '今日拦截统计不可用' : '今日拦截统计不可用 · 近 24 小时拦截 ' + recentCount + ' 次'
}
function stateLabel(item: Ability) {
  if (!item.enabled) return { state: 'disabled', text: '已关闭' }
  if (item.status === 'error') return { state: 'error', text: '报错' }
  return { state: 'ok', text: '已开启' }
}
const installedCards = computed(() => visibleInstalled.value.map(({ item, tools }) => ({
  item,
  tools,
  status: stateLabel(item),
  risk: risks[item.risk] ?? '未评级',
  blocked: blockedLabel(item.blockedToday, item.blocked24h),
  called: timeLabel(item.lastCallAt),
})))

function timeLabel(value: unknown) {
  if (typeof value !== 'string' || !value) return ''
  const time = new Date(value)
  return Number.isFinite(time.valueOf()) ? time.toLocaleString('zh-CN', { hour12: false }) : ''
}
function bridgeCredentials() {
  return { origin: apiClient.baseUrl, token: apiClient.token }
}
async function load() {
  if (!active.value) return
  const request = ++revision
  loading.value = true
  error.value = ''
  try {
    const result = await tool<{ apiVersion: number; source?: 'local'; modules: Ability[]; blockedToday?: number | null; blocked24h?: number | null }>(
      'abilityRegistry', bridgeCredentials())
    if (request !== revision) return
    if (result.apiVersion !== 1 || !Array.isArray(result.modules)) throw Error('连接的桥接版本不支持能力模块。')
    legacyBridge.value = false
    isLocal.value = result.source === 'local'
    modules.value = result.modules
    blockedToday.value = verifiedCount(result.blockedToday)
    blocked24h.value = verifiedCount(result.blocked24h)
    if (showAudit.value) void readAudit()
  } catch (e) {
    if (request !== revision) return
    const reason = failure(e)
    error.value = reason === 'HTTP 404' ? '连接的桥接版本还没有能力模块。' : reason
    legacyBridge.value = error.value === '连接的桥接版本还没有能力模块。' ||
      error.value === '连接的桥接版本不支持能力模块。'
    if (legacyBridge.value) modules.value = []
  } finally { if (request === revision) loading.value = false }
}
async function readAudit() {
  if ((!isLocal.value && !props.bridgeConnected) || !active.value) return
  const request = revision
  auditError.value = ''
  auditLoading.value = true
  try {
    const result = await tool<{ entries: AuditEntry[] }>('abilityAudit', bridgeCredentials())
    if (request === revision && showAudit.value) audit.value = result.entries
  } catch (e) {
    if (request === revision && showAudit.value) auditError.value = failure(e)
  } finally { if (request === revision) auditLoading.value = false }
}
function toggleAudit() {
  showAudit.value = !showAudit.value
  if (showAudit.value) void readAudit()
}
async function update(item: Ability, change: { enabled: boolean } | { installed: boolean }, label: string) {
  if ((!isLocal.value && !props.bridgeConnected) || !active.value || busy.value || loading.value) return
  const request = revision
  busy.value = true
  error.value = notice.value = ''
  try {
    const result = await tool<{ module: Ability }>('abilityUpdate', { ...bridgeCredentials(), id: item.id, ...change })
    if (request !== revision) return
    modules.value = modules.value.map(current => current.id === item.id ? result.module : current)
    confirming.value = undefined
    notice.value = '已' + label + '「' + item.name + '」。'
  } catch (e) { if (request === revision) error.value = failure(e) }
  finally { busy.value = false }
}
function clear() {
  revision++
  modules.value = []
  audit.value = []
  blockedToday.value = blocked24h.value = null
  confirming.value = undefined
  legacyBridge.value = auditLoading.value = false
  isLocal.value = false
  loading.value = showAudit.value = false
  error.value = notice.value = auditError.value = ''
}

watch([() => props.bridgeConnected, qqEnabled], () => { clear(); void load() }, { immediate: true })
onActivated(() => { if (!active.value) { active.value = true; void load() } })
onDeactivated(() => { active.value = false; clear() })
onBeforeUnmount(clear)
usePanelRefresh(() => {
  if (!busy.value) void load()
})
</script>

<template>
  <div class="ability-page">
    <ModuleRegistry manage />
    <section class="tool-registry bridge-abilities" aria-labelledby="bridge-abilities-title">
      <header class="tool-head">
        <div>
          <h2 id="bridge-abilities-title">她的能力</h2>
          <p v-if="modules.length" class="tool-note">{{ modules.length }} 组能力 · {{ totalTools }} 个工具</p>
        </div>
        <button v-if="bridgeConnected || isLocal" class="tool-button subtle" type="button" :disabled="loading || busy" @click="load">刷新能力</button>
      </header>
      <p v-if="!bridgeConnected && !isLocal && !loading" class="tool-note">
        {{ bridgeConnecting ? '正在连接本机桥接…' : '连接本机桥接后即可管理伙伴已有的能力。' }}
      </p>
      <p v-if="error" role="alert" class="tool-error">{{ error }}</p>
      <p v-if="notice" role="status" class="tool-note">{{ notice }}</p>
      <p v-if="loading && !modules.length" role="status" class="tool-note">正在读取能力列表…</p>
      <p v-if="bridgeConnected && !loading && !error && !modules.length" class="tool-note">当前桥接没有可管理的能力。</p>
      <template v-if="modules.length">
        <div class="tool-bar">
          <input v-model="query" type="search" aria-label="搜索伙伴能力" placeholder="搜索能力、工具名或说明">
          <button type="button" class="tool-button" :aria-expanded="showAudit" @click="toggleAudit">拦截记录</button>
        </div>
        <p class="tool-note ability-totals">开 {{ enabledCount }} · 关 {{ installed.length - enabledCount }}
          <span v-if="uninstalled.length"> · 已卸载 {{ uninstalled.length }}</span>
          · {{ blockedLabel(blockedToday, blocked24h) }}</p>
        <p v-if="isLocal" class="tool-note ability-policy">伙伴可以在 Cetvia 聊天中调用已接入的工具。需要账号的工具请先连接对应服务。</p>
        <p v-else class="tool-note ability-policy">每个工具仍受会话模式及原有权限限制。</p>
        <section v-if="showAudit" class="tool-surface ability-archive" aria-label="拦截记录">
          <p v-if="auditError" class="tool-error" role="alert">{{ auditError }}</p>
          <p v-else-if="auditLoading && !audit.length" class="tool-note" role="status">正在读取拦截记录…</p>
          <p v-else-if="!audit.length" class="tool-note">暂无拦截记录。</p>
          <ul v-else class="ability-list audit-list">
            <li v-for="(entry, index) in audit" :key="entry.at + '/' + index">
              <div><strong>{{ bridgePurpose(entry.tool).title }}</strong><code v-if="bridgePurpose(entry.tool).title !== entry.tool">{{ entry.tool }}</code><p>{{ entry.message }}</p></div>
              <time :datetime="entry.at">{{ timeLabel(entry.at) }}</time>
            </li>
          </ul>
        </section>
        <div v-if="installedCards.length" class="module-grid">
          <article v-for="{ item, tools, status, risk, blocked, called } in installedCards" :key="item.id"
            class="tool-surface module-card bridge-ability" :data-state="status.state" :data-risk="item.risk">
            <div class="module-heading">
              <span class="module-icon" aria-hidden="true">{{ icons[item.id] || '◇' }}</span>
              <h3>{{ item.name }}</h3>
              <span class="status" :data-state="status.state">{{ status.text }}</span>
            </div>
            <p class="tool-note ability-count">{{ item.tools.length }} 个工具<span v-if="isLocal"> · {{ item.nativeCount || 0 }} 个已接入 Cetvia 聊天</span></p>
            <p class="tool-note ability-risk">{{ risk === '未评级' ? risk : risk + '风险' }}</p>
            <p v-if="!item.enabled" class="tool-note">关闭后，调用此能力会收到已关闭提示。</p>
            <ToolPurposeList :items="tools" :open="Boolean(searchTerm)" />
            <details class="ability-members activity">
              <summary>调用记录</summary>
              <p class="tool-note">最近调用 <time v-if="called" :datetime="item.lastCallAt || undefined">{{ called }}</time><template v-else>暂无调用记录</template></p>
              <p class="tool-note">{{ blocked }}</p>
              <p class="tool-note">最近拦截 {{ item.lastError ? timeLabel(item.lastError.at) + ' · ' + item.lastError.tool : '无' }}</p>
            </details>
            <div v-if="confirming === item.id" class="detail-actions" role="group" :aria-label="'确认卸载 ' + item.name">
              <button type="button" class="tool-button danger" :disabled="busy || loading" @click="update(item, { installed: false }, '卸载')">确认卸载</button>
              <button type="button" class="tool-button" :disabled="busy" @click="confirming = undefined">取消</button>
            </div>
            <div v-else class="detail-actions">
              <AbilityTryButton v-if="item.enabled && (!isLocal || (item.nativeCount || 0) > 0)"
                :ability="{ id: item.id }" :name="item.name" :disabled="busy || loading"
                :prompt="examples[item.id] || ('我想试试「' + item.name + '」。请看看这项能力里有哪些工具，给我一个可以尝试的例子。')" />
              <button type="button" class="tool-button" :disabled="busy || loading" :aria-label="(item.enabled ? '关闭 ' : '开启 ') + item.name"
                @click="update(item, { enabled: !item.enabled }, item.enabled ? '关闭' : '开启')">{{ item.enabled ? '关闭' : '开启' }}</button>
              <button type="button" class="tool-button" :disabled="busy || loading" :aria-label="'卸载 ' + item.name" @click="confirming = item.id">卸载</button>
            </div>
          </article>
        </div>
        <p v-if="!visible.length" class="tool-note">没有找到匹配的能力或工具。</p>
        <details v-if="visibleUninstalled.length" class="tool-surface ability-archive" :open="Boolean(searchTerm)">
          <summary>{{ isLocal ? '已卸载的能力' : '已卸载的桥接能力' }} · {{ uninstalled.length }}</summary>
          <ul class="ability-list">
            <li v-for="{ item, tools } in visibleUninstalled" :key="item.id">
              <div><strong>{{ item.name }}</strong><ToolPurposeList :items="tools" :open="Boolean(searchTerm)" /></div>
              <button type="button" class="tool-button" :disabled="busy || loading" :aria-label="'重新安装 ' + item.name"
                @click="update(item, { installed: true }, '重新安装')">重新安装</button>
            </li>
          </ul>
        </details>
      </template>
      <details v-if="bridgeConnected" class="tool-surface ability-archive bridge-settings"
        @toggle="behaviorOpened ||= ($event.currentTarget as HTMLDetailsElement).open">
        <summary>{{ legacyBridge ? '兼容设置' : '会话与通知设置' }}</summary>
        <BridgeFeatures v-if="behaviorOpened" :compact="!legacyBridge" />
      </details>
    </section>
  </div>
</template>
