<script setup lang="ts">
import { computed, nextTick, onDeactivated, reactive, ref } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import { apiClient } from '@/api/client'
import { qqEnabled } from '@/stores/qqIntegration'
import {
  panelBackup,
  panelConn,
  panelHealth,
  panelHealthRun,
  panelLogs,
  panelStartManagedSnowluma,
  panelRestartFromMaintenance,
} from '@/api/endpoints'
import AppCard from '@/components/AppCard.vue'
import ChannelConnectionCard from '@/components/ChannelConnectionCard.vue'
import PartnerBackupCard from '@/components/PartnerBackupCard.vue'
import FieldRow from '@/components/FieldRow.vue'
import { emptyHealthPayload, hoursAgo, parseHealthPayload, parseLogTail } from './types'
import type { HealthPayload } from './types'

/**
 * 维护页（照旧版 renderMaint()）：
 * 今日健康卡 + 桥接日志 + 最近备份 + 快捷操作。
 * 首屏安全：data 用空形状初始化，模板不会读到 undefined。
 */
const data = reactive<HealthPayload>(emptyHealthPayload())
const logs = ref('')
const logError = ref('')
const loadingLogs = ref(true)
const loading = ref(true)
const loaded = ref(false)
const error = ref('')
type Action = 'health' | 'backup' | 'snow' | 'restart'
type Confirmation = Extract<Action, 'backup' | 'restart'>
const busy = ref<Action>()
const waitingForBridge = ref(false)
const pending = ref<Confirmation>()
const feedback = ref<{ message: string; error?: boolean }>()
const cancelButton = ref<HTMLButtonElement>()
let confirmTrigger: HTMLButtonElement | undefined
let healthRequest: Promise<void> | undefined
let logsRequest: Promise<void> | undefined

const actionLabels: Record<Action, string> = {
  health: '正在体检…',
  backup: '正在备份…',
  snow: '正在检查 SnowLuma…',
  restart: '正在请求重启桥接…',
}
const confirmations = {
  backup: { message: '将配置与人格卡保存到桥接的备份目录。', label: '确认备份' },
  restart: { message: '重启时，桥接连接会暂时中断。', label: '确认重启' },
}
const bridgeRecoveryTimeout = 150_000 // Existing bridge watchdog checks every two minutes.

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

function loadHealth() {
  if (healthRequest) return healthRequest
  loading.value = true
  error.value = ''
  healthRequest = panelHealth().then(response => {
    const parsed = parseHealthPayload(response)
    data.health = parsed.health
    data.logMB = parsed.logMB
    data.backups = parsed.backups
    data.starmap = parsed.starmap
    loaded.value = true
  }).catch((e: unknown) => {
    error.value = '健康数据读取失败。' + msg(e)
  }).finally(() => {
    loading.value = false
    healthRequest = undefined
  })
  return healthRequest
}

function loadLogs() {
  if (logsRequest) return logsRequest
  loadingLogs.value = true
  logError.value = ''
  logsRequest = panelLogs(120).then(response => {
    logs.value = parseLogTail(response)
  }).catch((e: unknown) => {
    logError.value = '桥接日志读取失败。' + msg(e)
  }).finally(() => {
    loadingLogs.value = false
    logsRequest = undefined
  })
  return logsRequest
}

const starSupport = ref('')
async function checkStarSupport() {
  const origin = apiClient.baseUrl, token = apiClient.token
  if (!origin || !token) { starSupport.value = ''; return }
  let message: string
  try {
    const result = await apiClient.request<{ version?: number; writable?: boolean }>('/api/console/chat-star', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'capability' }),
    }, { timeoutMs: 3500 })
    message = result.version === 1 && typeof result.writable === 'boolean'
      ? (result.writable ? '已支持从聊天保存星辰' : '伙伴正处于自由时段，星图暂缓写入')
      : '当前桥接版本未报告收藏能力'
  } catch (error) {
    message = /404|not found|405/i.test(String(error)) ? '更新外部桥接后，可从聊天保存到伙伴星图' : '暂时无法检查，请确认桥接已连接后刷新'
  }
  if (origin === apiClient.baseUrl && token === apiClient.token) starSupport.value = message
}
const activation = usePanelActivation(() => {
  if (!busy.value) return Promise.all([loadHealth(), loadLogs(), checkStarSupport()])
})

// —— 今日健康卡的派生值（health 为 null 时全部给 —）——
const h = computed(() => data.health)
const atMs = computed(() => {
  const at = h.value && h.value.at ? new Date(h.value.at).getTime() : 0
  return Number.isFinite(at) ? at : 0
})
const atText = computed(() =>
  atMs.value > 0 ? new Date(atMs.value).toLocaleString('zh-CN') : '还没有健康记录',
)
const ageHours = computed(() => hoursAgo(atMs.value))
const healthHint = computed(() => {
  if (loading.value && !loaded.value) return '读取中…'
  if (!loaded.value && error.value) return '暂时无法读取'
  if (!h.value) return atText.value
  const age = ageHours.value
  return '最近一次 ' + atText.value + (age != null ? '（' + age + ' 小时前）' : '')
})
const ledger = computed(() => (h.value ? h.value.ledger || '—' : '—'))
const ledgerOk = computed(() => ledger.value === 'OK')
const ledgerBroken = computed(() => ledger.value === 'BROKEN')
const ledgerLabel = computed(() => {
  if (ledgerOk.value) return '正常'
  if (ledgerBroken.value) return '对账不平'
  return ledger.value === 'UNKNOWN' ? '未核实' : ledger.value
})

/** 8 格统计：顺序与旧版一致 */
const stats = computed<Array<[string, string]>>(() => {
  const hv = h.value
  return [
    ['记忆总数', hv ? String(hv.total) : '—'],
    ['事实', hv ? String(hv.counts.fact) : '—'],
    ['教训', hv ? String(hv.counts.lesson) : '—'],
    ['星图事实', String(data.starmap.memories)],
    ['原话底账', String(data.starmap.messages)],
    ['实体', String(data.starmap.entities)],
    ['人格卡字数', hv ? String(hv.persona) : '—'],
    ['桥接日志', (data.logMB == null ? '—' : String(data.logMB)) + ' MB'],
  ]
})

const backupCount = computed(() => data.backups.length)
const footer = computed(() => {
  const hv = h.value
  return (
    '待处理信 ' + (hv ? hv.pending : '—') + ' 封 · 归档 ' + (hv ? hv.archived : '—') +
    ' 条 · 备份 ' + backupCount.value + ' 个'
  )
})

const backups = computed(() =>
  data.backups.slice(0, 6).map((b) => ({
    name: b.name,
    text: b.mb + ' MB · ' + (b.at ? new Date(b.at).toLocaleString('zh-CN') : '—'),
  })),
)

async function ask(action: Confirmation, event: MouseEvent) {
  if (busy.value || pending.value) return
  confirmTrigger = event.currentTarget as HTMLButtonElement
  pending.value = action
  feedback.value = undefined
  await nextTick()
  cancelButton.value?.focus?.()
}

async function dismissConfirmation() {
  pending.value = undefined
  const trigger = confirmTrigger
  confirmTrigger = undefined
  await nextTick()
  trigger?.focus?.()
}

async function runHealth() {
  const result = await panelHealthRun()
  await Promise.all([healthRequest, logsRequest])
  await Promise.all([loadHealth(), loadLogs()])
  const completed = parseHealthPayload(result).health
  const warnings = completed?.warnings.length ?? 0
  return warnings ? '体检完成，发现 ' + warnings + ' 项提示。' : '体检完成。'
}

async function doBackup() {
  const result = await panelBackup()
  await healthRequest
  await loadHealth()
  if (!Array.isArray(result.copied)) return '备份请求已完成。'
  return result.copied.length ? '已备份 ' + result.copied.length + ' 个文件。' : '未找到可备份的文件。'
}

async function startSnowluma() {
  const result = await panelStartManagedSnowluma()
  if (result.connected) return 'SnowLuma 已连接。'
  return typeof result.message === 'string' && result.message ? result.message : '已请求启动 SnowLuma。'
}

async function restartBridge() {
  const result = await panelRestartFromMaintenance()
  activation.invalidate()
  const accepted = typeof result.message === 'string' && result.message ? result.message : '已请求重启桥接。'
  waitingForBridge.value = true
  const started = Date.now()
  let observedOffline = false
  try {
    while (activation.active.value && Date.now() - started < bridgeRecoveryTimeout) {
      await new Promise(resolve => setTimeout(resolve, 1000))
      if (!activation.active.value) return accepted
      const status = await panelConn(1800).catch(() => undefined)
      if (status?.bridge !== true) {
        observedOffline = true
        continue
      }
      if (!observedOffline && Date.now() - started < 7000) continue
      await Promise.all([healthRequest, logsRequest])
      await Promise.all([loadHealth(), loadLogs()])
      return observedOffline ? '桥接已重新连通。' : '桥接已响应。'
    }
    if (!activation.active.value) return accepted
    throw Error('2 分 30 秒内未等到桥接响应，请检查桥接服务。')
  } finally {
    waitingForBridge.value = false
  }
}

const actions = { health: runHealth, backup: doBackup, snow: startSnowluma, restart: restartBridge }
const failures = { health: '体检失败', backup: '备份失败', snow: '启动 SnowLuma 失败', restart: '重启桥接失败' }
async function run(action: Action) {
  if (busy.value || (pending.value && action !== pending.value)) return
  if ((action === 'backup' || action === 'restart') && pending.value !== action) return
  pending.value = undefined
  busy.value = action
  feedback.value = undefined
  try {
    feedback.value = { message: await actions[action]() }
  } catch (e) {
    feedback.value = { message: failures[action] + '。' + msg(e), error: true }
  } finally {
    busy.value = undefined
    if (confirmTrigger && activation.active.value) await dismissConfirmation()
  }
}

onDeactivated(() => {
  pending.value = undefined
  confirmTrigger = undefined
})
</script>

<template>
  <div>
    <ChannelConnectionCard />
      <p v-if="starSupport" class="muted" role="status">伙伴星图 · {{ starSupport }}</p>
    <PartnerBackupCard />
    <AppCard title="今日健康" :hint="healthHint">
      <p v-if="error" class="degrade" role="alert">{{ error }}{{ loaded ? ' 当前显示上次读取的结果。' : '' }}
        <button class="btn" type="button" :disabled="loading || !!busy" @click="loadHealth">重读健康数据</button>
      </p>
      <template v-if="loaded">
        <FieldRow label="账本" hint="体检与归档对账结果">
          <span class="ledger" :class="{ ok: ledgerOk, bad: ledgerBroken }">{{ ledgerLabel }}</span>
        </FieldRow>
        <p v-if="h?.ledgerOut && !ledgerOk" class="muted">{{ h.ledgerOut }}</p>
        <ul v-if="h?.warnings.length" class="health-warnings" aria-label="体检提示">
          <li v-for="(warning, index) in h.warnings" :key="index">{{ warning }}</li>
        </ul>
        <div class="grid">
          <div v-for="[k, v] in stats" :key="k" class="stat">
            <b>{{ v }}</b>
            <span>{{ k }}</span>
          </div>
        </div>
        <div class="foot-line">{{ footer }}</div>
      </template>
    </AppCard>

    <AppCard title="桥接日志" hint="最近 120 行">
      <p v-if="logError" class="degrade" role="alert">{{ logError }}</p>
      <p v-if="loadingLogs" class="empty" role="status">正在读取日志…</p>
      <textarea v-if="logs" class="log-ta" aria-label="桥接日志内容" readonly :value="logs"></textarea>
    </AppCard>

    <AppCard v-if="loaded" title="最近备份" :hint="backupCount + ' 个'">
      <FieldRow v-for="b in backups" :key="b.name" :label="b.name" :hint="b.text" />
      <p v-if="!backups.length" class="empty">还没有备份记录。</p>
    </AppCard>

    <AppCard title="维护操作">
      <div class="acts" :aria-busy="!!busy">
        <button class="btn" type="button" :disabled="loadingLogs || !!busy || !!pending" @click="loadLogs">刷新日志</button>
        <button class="btn" type="button" :disabled="!!busy || !!pending" @click="run('health')">重新体检</button>
        <button class="btn" type="button" :disabled="!!busy || !!pending" @click="ask('backup', $event)">备份配置与人格卡</button>
        <button v-if="qqEnabled" class="btn" type="button" :disabled="!!busy || !!pending" @click="run('snow')">拉起 SnowLuma</button>
        <button class="btn danger" type="button" :disabled="!!busy || !!pending" @click="ask('restart', $event)">重启桥接</button>
      </div>
      <div v-if="pending" class="confirm-action" role="group" :aria-label="confirmations[pending].label"
        @keydown.esc.prevent="dismissConfirmation">
        <p>{{ confirmations[pending].message }}</p>
        <div class="acts">
          <button ref="cancelButton" class="btn" type="button" @click="dismissConfirmation">取消</button>
          <button class="btn" :class="{ danger: pending === 'restart' }" type="button" @click="run(pending)">{{ confirmations[pending].label }}</button>
        </div>
      </div>
      <p v-if="busy" class="feedback" role="status">{{ waitingForBridge ? '正在等待桥接恢复…' : actionLabels[busy] }}</p>
      <p v-else-if="feedback" class="feedback" :class="{ 'feedback-error': feedback.error }"
        :role="feedback.error ? 'alert' : 'status'">{{ feedback.message }}</p>
    </AppCard>
  </div>
</template>

<style scoped>
.empty {
  color: var(--wc-muted-2);
  font-size: 13px;
  margin: 8px 0 0;
}
.degrade {
  margin: 0 0 12px;
  padding: 8px 14px;
  font-size: 12px;
  color: var(--wc-warn);
  background: rgba(231, 163, 62, 0.14);
  border: 1px solid rgba(231, 163, 62, 0.38);
  border-radius: var(--wc-radius-md);
}
.ledger {
  font-size: 12px;
}
.ledger.ok {
  color: var(--wc-ok);
}
.ledger.bad {
  color: var(--wc-danger);
}
.muted {
  color: var(--wc-muted-2);
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.health-warnings {
  margin: 10px 0;
  padding-inline-start: 22px;
  font-size: 13px;
  color: var(--wc-warn);
  overflow-wrap: anywhere;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(150px, 100%), 1fr));
  gap: 10px;
  margin: 10px 0 4px;
}
.stat {
  background: rgba(12, 36, 60, 0.55);
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-md);
  padding: 10px 12px;
}
.stat b {
  display: block;
  font-size: 18px;
  color: #d3e5f7;
  font-weight: 700;
}
.stat span {
  font-size: 11.5px;
  color: var(--wc-muted);
}
.foot-line {
  font-size: 12px;
  color: var(--wc-muted-2);
  padding: 10px 0 4px;
}
.log-ta {
  width: 100%;
  height: 40vh;
  margin: 12px 0 6px;
  padding: 10px 12px;
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-sm);
  background: rgba(4, 18, 34, 0.72);
  color: #cfe3f6;
  font: 12px/1.6 Consolas, 'Courier New', monospace;
  resize: vertical;
}
.log-ta:focus {
  outline: 2px solid rgba(160, 200, 245, 0.45);
}
.acts {
  display: flex;
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 7px;
}
.confirm-action {
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-md);
  margin-top: 12px;
  padding: 10px 12px;
  background: var(--wc-panel);
}
.confirm-action p, .feedback {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.confirm-action p {
  margin: 0;
}
.feedback {
  margin: 10px 0 0;
  color: var(--wc-ink);
}
.feedback-error {
  color: var(--wc-danger);
}
.btn {
  border: 1px solid rgba(160, 200, 245, 0.38);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  color: #d3e5f7;
  padding: 7px 16px;
  border-radius: 9px;
  font-size: 13px;
  cursor: pointer;
  font-family: inherit;
  transition: filter 0.12s, background 0.12s;
}
.btn:hover {
  background: var(--wc-warm);
}
.btn.danger {
  border-color: rgba(226, 112, 107, 0.5);
  color: var(--wc-danger);
}
.btn.danger:hover {
  background: rgba(226, 112, 107, 0.2);
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
