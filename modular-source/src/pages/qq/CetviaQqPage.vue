<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import { useDocumentVisible } from '@/api/panelPolling'
import AppCard from '@/components/AppCard.vue'
import CetviaQqTools from './CetviaQqTools.vue'
import CetviaExternalSend from './CetviaExternalSend.vue'
import { cetvia, type CetviaQqSettings, type CetviaQqStatus, type CetviaSnowlumaSettings } from '@/cetvia'

type Mode = CetviaQqStatus['mode']
type Operation = 'refresh' | 'start' | 'stop' | 'mode' | 'port' | 'setup' | 'config' | 'snow-config' | 'snow-start' | 'snow-stop'

const status = ref<CetviaQqStatus | null>(null)
const operation = ref<Operation | null>(null)
const feedback = ref('')
const error = ref(false)
const portDraft = ref('')
const portEdited = ref(false)
const now = ref(Date.now())
const settings = ref<CetviaQqSettings | null>(null)
const whitelist = ref('')
const groupTargets = ref('')
const groupAdminTargets = ref('')
const accessToken = ref('')
const clearToken = ref(false)
const snowSettings = ref<CetviaSnowlumaSettings | null>(null)
const snowDirectory = ref('')
const qqExecutable = ref('')
const webuiPassword = ref('')
const clearWebuiPassword = ref(false)
let alive = true

const statusLabels: Record<CetviaQqStatus['state'], string> = {
  idle: '未启动',
  connected: '已连接',
  'login-required': '登录失效',
  degraded: '连接需要处理',
}
const modeLabels: Record<Mode, string> = {
  bundled: '内置桥接',
  external: '外部桥接',
}
const modes: Mode[] = ['bundled', 'external']
const errors: Record<Operation, string> = {
  refresh: '读不到 QQ 连接状态。请稍后刷新。',
  start: '内置桥接未能启动。请刷新状态后重试。',
  stop: '暂时无法停止 Cetvia 启动的服务。请刷新状态后重试。',
  mode: '暂时无法切换连接方式。',
  port: '暂时无法保存桥接端口。',
  setup: '打不开 QQ 设置窗口。请在 SnowLuma 里手动打开。',
  config: '暂时无法保存内置桥接配置。',
  'snow-config': '暂时无法保存 SnowLuma 设置。',
  'snow-start': 'SnowLuma 连接尚未完成，请查看状态提示。',
  'snow-stop': '暂时无法停止 Cetvia 启动的 SnowLuma。',
}
const stateLabel = computed(() => status.value ? statusLabels[status.value.state] :
  operation.value ? '读取中…' : '状态未知')
const stopAllowed = computed(() => Boolean(status.value?.bridgeOwned || status.value?.qqOwned || status.value?.snowlumaOwned))
const cooldown = computed(() => Math.max(0, Math.ceil(((status.value?.cooldownUntil ?? 0) - now.value) / 1000)))
const snowCooldown = computed(() => Math.max(0, Math.ceil(((status.value?.snowlumaCooldownUntil ?? 0) - now.value) / 1000)))
const snowOwned = computed(() => Boolean(status.value?.qqOwned || status.value?.snowlumaOwned))
const controlsDisabled = computed(() => !status.value || operation.value !== null || status.value.busy)
const startAllowed = computed(() => status.value?.mode === 'bundled' && !status.value.bridgeOwned &&
  status.value.bridgeHealthy !== true)
const portValue = computed(() => /^\d{1,5}$/.test(portDraft.value) ? Number(portDraft.value) : NaN)
const portValid = computed(() => Number.isInteger(portValue.value) && portValue.value >= 1024 && portValue.value <= 65535)
const portChanged = computed(() => portValue.value !== status.value?.bridgePort)
const portEditable = computed(() => status.value?.mode === 'bundled' && !stopAllowed.value && status.value.bridgeHealthy !== true)

function yesNo(value: boolean | null | undefined, yes = '可用', no = '不可用') {
  return value == null ? '待确认' : value ? yes : no
}

function applyStatus(next: CetviaQqStatus) {
  const modeChanged = next.mode !== status.value?.mode
  status.value = next
  activation.markFresh()
  if (!portEdited.value || modeChanged || portDraft.value === String(next.bridgePort)) {
    portDraft.value = String(next.bridgePort)
    portEdited.value = false
  }
}

async function perform(action: Operation, load: () => Promise<CetviaQqStatus | boolean | null> | undefined) {
  if (operation.value) return
  operation.value = action
  feedback.value = ''
  error.value = false
  try {
    const result = await load()
    if (!alive) return
    if (!result) throw new Error()
    if (result !== true) applyStatus(result)
  } catch {
    if (alive) {
      feedback.value = errors[action]
      error.value = true
    }
  } finally {
    if (alive) operation.value = null
  }
}

function refresh() {
  return perform('refresh', () => cetvia?.qqStatus?.())
}

async function loadSnowSettings() {
  if (!cetvia?.qqSnowlumaSettings) return
  const values = await cetvia.qqSnowlumaSettings()
  if (alive && values) {
    snowSettings.value = values
    snowDirectory.value = values.snowlumaDir
    qqExecutable.value = values.qqExecutable
  }
}

function saveSnowSettings() {
  if (controlsDisabled.value) return
  void perform('snow-config', async () => {
    const value = await cetvia?.qqSnowlumaConfigure({ snowlumaDir: snowDirectory.value.trim(),
      qqExecutable: qqExecutable.value.trim(), webuiPassword: webuiPassword.value,
      clearPassword: clearWebuiPassword.value })
    if (value?.message === 'SnowLuma 设置已保存。') {
      webuiPassword.value = ''; clearWebuiPassword.value = false
      await loadSnowSettings()
    }
    return value ?? null
  })
}

function startSnowluma() {
  if (controlsDisabled.value || snowCooldown.value || status.value?.mode !== 'bundled') return
  void perform('snow-start', () => cetvia?.qqSnowlumaStart())
}

function stopSnowluma() {
  if (controlsDisabled.value || !snowOwned.value) return
  void perform('snow-stop', () => cetvia?.qqSnowlumaStop())
}

function start() {
  if (controlsDisabled.value || !startAllowed.value || cooldown.value) return
  void perform('start', () => cetvia?.qqStart?.())
}

function stop() {
  if (controlsDisabled.value || !stopAllowed.value) return
  void perform('stop', () => cetvia?.qqStop?.())
}

function setMode(mode: Mode) {
  if (controlsDisabled.value || status.value?.mode === mode || stopAllowed.value) return
  void perform('mode', () => cetvia?.qqSetMode?.(mode))
}

function setPort() {
  if (controlsDisabled.value || !portEditable.value || !portValid.value || !portChanged.value) return
  void perform('port', () => cetvia?.qqSetPort?.(portValue.value))
}

function openSetup() {
  if (controlsDisabled.value) return
  void perform('setup', () => cetvia?.qqOpenSetup?.())
}

watch(() => status.value?.mode, async (mode, _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  settings.value = null
  snowSettings.value = null
  accessToken.value = ''
  clearToken.value = false
  if (mode !== 'bundled' || !cetvia?.qqSettings) return
  try {
    await loadSnowSettings()
    const values = await cetvia.qqSettings()
    if (!active || !values) return
    applySettings(values)
  } catch { /* the connection view still works */ }
})

function applySettings(values: CetviaQqSettings) {
  settings.value = { ...values }
  whitelist.value = values.whitelist.join('\n')
  groupTargets.value = (values.groupTargets ?? []).join('\n')
  groupAdminTargets.value = (values.groupAdminTargets ?? []).join('\n')
}

const savedSettings = ref<CetviaQqSettings | null>(null)
watch(() => settings.value, value => { savedSettings.value = value ? { ...value } : null })
const toolAvailable = computed(() => status.value?.mode === 'bundled' &&
  status.value.bridgeOwned && status.value.bridgeHealthy === true && !operation.value && !status.value.busy)

function asTargets(value: string) {
  return [...new Set(value.split(/[\s,，]+/).filter(Boolean))]
}

const groupConfigValid = computed(() => {
  const all = asTargets(groupTargets.value)
  const admins = asTargets(groupAdminTargets.value)
  return all.length <= 50 && all.every(id => /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id))) &&
    admins.every(id => all.includes(id))
})

function saveSettings() {
  const api = cetvia
  if (controlsDisabled.value || !portEditable.value || !settings.value || !api?.qqConfigure || !groupConfigValid.value) return
  const input = settings.value
  void perform('config', async () => {
    const result = await api.qqConfigure({
      ownerQQ: input.ownerQQ.trim(), botQQ: input.botQQ.trim(), dshBaseUrl: input.dshBaseUrl.trim(),
      provider: input.provider, forwarding: input.forwarding,
      whitelist: asTargets(whitelist.value), accessToken: accessToken.value.trim(), clearToken: clearToken.value,
      toolsEnabled: input.toolsEnabled === true, sendingEnabled: input.sendingEnabled === true,
      selfHeal: input.selfHeal !== false, groupTargets: asTargets(groupTargets.value), groupAdminTargets: asTargets(groupAdminTargets.value),
    })
    if (result?.message === '内置桥接配置已保存。') {
      accessToken.value = ''
      clearToken.value = false
      const saved = await api.qqSettings()
      if (alive && saved) applySettings(saved)
    }
    return result
  })
}

const activation = usePanelActivation(refresh)
const visible = useDocumentVisible()
const lastDeadline = computed(() => Math.max(status.value?.cooldownUntil ?? 0, status.value?.snowlumaCooldownUntil ?? 0))
watch([activation.active, visible, lastDeadline], ([active, shown, deadline], _, cleanup) => {
  if (!active || !shown) return
  let timer: ReturnType<typeof setTimeout> | undefined
  function tick() {
    now.value = Date.now()
    const remaining = deadline - now.value
    if (remaining > 0) timer = setTimeout(tick, Math.min(1000, remaining))
  }
  tick()
  cleanup(() => clearTimeout(timer))
})

onBeforeUnmount(() => {
  alive = false
})
</script>

<template>
  <div class="qq-page">
    <AppCard title="连接状态">
      <p v-if="!cetvia?.qqStatus" class="muted">请在 Cetvia 桌面应用中查看 QQ 连接。</p>
      <template v-else>
        <div class="status-row">
          <span class="pill" :data-state="status?.state" role="status">{{ stateLabel }}</span>
          <div class="controls">
            <RouterLink v-if="cetvia?.channelConnection" class="repair-link" to="/maint">DSH通道自检与修复</RouterLink>
            <button class="button" type="button" :disabled="operation !== null" @click="refresh">
              {{ operation === 'refresh' ? '正在刷新…' : '刷新状态' }}
            </button>
          </div>
        </div>
        <p v-if="feedback || status?.message" class="message" :class="{ error }" role="status">
          {{ feedback || status?.message }}
        </p>
        <p v-else-if="status?.state === 'login-required'" class="message" role="status">
          请在 SnowLuma 中重新登录 QQ，再回来刷新。
        </p>
        <p v-else-if="status?.state === 'degraded'" class="message" role="status">
          请刷新获取诊断，并检查已配置的桥接地址和访问令牌。
        </p>
        <dl v-if="status" class="metrics">
          <div><dt>连接方式</dt><dd>{{ modeLabels[status.mode] }}</dd></div>
          <div><dt>桥接端口</dt><dd>{{ status.bridgePort }}</dd></div>
          <div><dt>QQ 登录</dt><dd>{{ yesNo(status.qqLoggedIn ?? (status.nickname ? true : status.state === 'login-required' ? false : null), '已确认登录', '桥接未确认登录') }}</dd></div>
          <div><dt>QQ 账号 / 昵称</dt><dd>{{ status.nickname || status.qqUserId || '接口未提供' }}</dd></div>
          <div><dt>QQ 进程</dt><dd>{{ status.qqProcessCount === null ? '待确认' : status.qqProcessCount + ' 个' }}</dd></div>
          <div><dt>桥接服务</dt><dd>{{ yesNo(status.bridgeHealthy) }}</dd></div>
          <div><dt>QQ 接口 3000</dt><dd>{{ yesNo(status.oneBotHttpOpen) }}</dd></div>
          <div><dt>消息通道 3001</dt><dd>{{ yesNo(status.oneBotWsOpen) }}</dd></div>
          <div><dt>WebUI 端口</dt><dd>{{ status.webUiPort ?? (status.webUiPortOpen === false ? '未监听' : '待确认') }}</dd></div>
          <div v-if="status.mode === 'external'"><dt>记忆条数</dt><dd>{{ status.memoryCount == null ? '尚无体检数据' : status.memoryCount + ' 条' }}</dd></div>
        </dl>
        <ul v-if="status?.diagnostics?.length" class="diagnostics" aria-label="连接诊断">
          <li v-for="item in status.diagnostics" :key="item">{{ item }}</li>
        </ul>
        <details v-if="status" class="extra">
          <summary>连接详情</summary>
          <dl class="metrics">
            <div><dt>SnowLuma 进程</dt><dd>{{ status.snowlumaProcessCount == null ? '接口未提供' : status.snowlumaProcessCount + ' 个' }}</dd></div>
            <div><dt>好友列表读取耗时</dt><dd>{{ status.friendListLatencyMs == null ? '接口未提供' : status.friendListLatencyMs + ' 毫秒' }}</dd></div>
            <div v-if="status.mode === 'external'"><dt>桥接响应耗时</dt><dd>{{ status.bridgeRttMs == null ? '待确认' : status.bridgeRttMs + ' 毫秒' }}</dd></div>
            <div v-if="status.mode === 'external'"><dt>星图记忆</dt><dd>{{ status.starmapMemoryCount == null ? '接口未提供' : status.starmapMemoryCount + ' 条（桥接报告）' }}</dd></div>
            <div><dt>DSH</dt><dd>{{ yesNo(status.dshReady, '就绪', '未就绪') }}</dd></div>
            <div v-if="status.mode === 'bundled'"><dt>私聊转发</dt><dd>{{ yesNo(status.messagingReady ?? null, '就绪', '未就绪') }}</dd></div>
          </dl>
        </details>
      </template>
    </AppCard>

    <AppCard v-if="status" title="连接设置">
      <div class="setup">
        <div>
          <div class="field-title" id="qq-mode-label">连接方式</div>
          <div class="controls" role="group" aria-labelledby="qq-mode-label">
            <button
              v-for="mode in modes"
              :key="mode"
              type="button"
              class="button"
              :aria-pressed="status.mode === mode"
              :disabled="controlsDisabled || stopAllowed || status.modeLocked"
              @click="setMode(mode)"
            >{{ modeLabels[mode] }}</button>
          </div>
          <p v-if="stopAllowed" class="muted">切换方式前，请先停止由 Cetvia 启动的服务。</p>
          <p v-else-if="status.modeLocked" class="muted">{{ status.modeNotice }}</p>
          <p v-else-if="status.mode === 'external'" class="muted">外部桥接由你单独启动和管理。</p>
        </div>

        <form v-if="status.mode === 'bundled'" class="port-form" @submit.prevent="setPort">
          <label class="field-title" for="qq-bridge-port">内置桥接端口</label>
          <div class="controls">
            <input
              id="qq-bridge-port"
              v-model.trim="portDraft"
              class="port"
              inputmode="numeric"
              maxlength="5"
              autocomplete="off"
              :aria-invalid="portEdited && !portValid"
              :disabled="controlsDisabled || !portEditable"
              @input="portEdited = true"
            >
            <button class="button" type="submit" :disabled="controlsDisabled || !portEditable || !portValid || !portChanged">
              {{ operation === 'port' ? '正在保存…' : '保存端口' }}
            </button>
          </div>
          <p v-if="portEdited && !portValid" class="muted">请输入 1024 到 65535 之间的端口。</p>
        </form>

        <details v-if="settings" class="extra">
          <summary>账号、DSH、转发和 QQ 工具</summary>
          <form class="setup" @submit.prevent="saveSettings">
            <fieldset class="qq-config" :disabled="controlsDisabled || !portEditable">
              <label>主人 QQ<input v-model="settings.ownerQQ" inputmode="numeric" maxlength="16" autocomplete="off"></label>
              <label>机器人 QQ<input v-model="settings.botQQ" inputmode="numeric" maxlength="16" autocomplete="off"></label>
              <label>本包 DSH 地址<input v-model="settings.dshBaseUrl" maxlength="48" placeholder="http://127.0.0.1:3334"></label>
              <label>OneBot 实现<select v-model="settings.provider">
                <option value="onebot">通用 OneBot v11</option><option value="snowluma">SnowLuma</option>
                <option value="napcat">NapCat</option><option value="llonebot">LLOneBot</option><option value="lagrange">Lagrange</option>
              </select></label>
              <label>私聊白名单<textarea v-model="whitelist" rows="2" maxlength="420" placeholder="每行一个 QQ 号，最多 20 个"></textarea></label>
              <label>OneBot 访问令牌<input v-model="accessToken" maxlength="512" type="password" autocomplete="new-password"
                :placeholder="settings.tokenSaved ? '已保存' : '按协议端配置填写'" :disabled="clearToken"></label>
              <p v-if="settings.provider === 'snowluma'" class="muted">请在 SnowLuma 设置中把 HTTP 3000 和 WebSocket 3001 的访问令牌设为相同，再填入这里。</p>
              <label v-if="settings.tokenSaved" class="check"><input v-model="clearToken" type="checkbox">清除已保存的令牌</label>
              <label class="check"><input v-model="settings.forwarding" type="checkbox">启用白名单私聊转发</label>
              <label class="check"><input v-model="settings.toolsEnabled" type="checkbox">启用 QQ 工具</label>
              <label class="check"><input v-model="settings.sendingEnabled" type="checkbox">允许通过桥接发送 QQ 消息</label>
              <label class="check"><input v-model="settings.selfHeal" type="checkbox">断线后自动重连</label>
              <label>群聊白名单<textarea v-model="groupTargets" rows="2" maxlength="900" placeholder="每行一个群号，最多 50 个"></textarea></label>
              <label>群管理白名单<textarea v-model="groupAdminTargets" rows="2" maxlength="900" placeholder="填写已列入群聊白名单的群号"></textarea></label>
              <p v-if="!groupConfigValid" class="muted error">请填写有效群号。群管理白名单只能包含群聊白名单里的群。</p>
              <button type="submit" class="button" :disabled="!groupConfigValid">保存内置桥接配置</button>
            </fieldset>
            <p class="muted">在聊天页完成本包 DSH 登录。启用转发后，只有主人和白名单联系人的 QQ 私聊文字会送给 DSH。</p>
          </form>
        </details>

        <div class="controls" aria-label="服务操作">
          <button v-if="status.mode === 'bundled'" class="button primary" type="button"
            :disabled="controlsDisabled || !startAllowed || cooldown > 0" @click="start">
            {{ operation === 'start' ? '正在启动…' : '启动内置桥接' }}
          </button>
          <button v-if="status.mode === 'bundled' || stopAllowed" class="button stop" type="button"
            :disabled="controlsDisabled || !stopAllowed" @click="stop">
            {{ operation === 'stop' ? '正在停止…' : '停止 Cetvia 启动的服务' }}
          </button>
          <button v-if="cetvia?.qqOpenSetup && status.mode === 'bundled' && status.webUiPortOpen" class="button" type="button"
            :disabled="controlsDisabled" @click="openSetup">
            {{ operation === 'setup' ? '正在打开…' : '打开 SnowLuma 设置' }}
          </button>
        </div>
        <p v-if="cooldown > 0" class="muted">请在 {{ cooldown }} 秒后重试启动。</p>
        <p v-if="status.mode === 'bundled' && status.state !== 'connected'" class="muted">
          请打开 SnowLuma，按它的指引手动连接并登录 QQ，然后回来刷新状态。
        </p>
      </div>
    </AppCard>
    <AppCard v-if="status?.mode === 'bundled' && cetvia?.qqSnowlumaSettings" title="SnowLuma 登录管理">
      <div class="setup">
        <p class="muted">优先使用程序目录下的 snowluma 文件夹。没有内置目录时，使用你选择的外部安装位置。</p>
        <p v-if="snowSettings" class="message">
          {{ snowSettings.source === 'bundled' ? '已检测到包内 SnowLuma' : snowSettings.source === 'external' ? '使用外部 SnowLuma' : '尚未找到 SnowLuma' }}
          <span v-if="snowSettings.version"> · {{ snowSettings.version }}</span>
        </p>
        <p v-if="snowSettings?.source === 'missing'" class="muted">
          请自行安装 SnowLumaDevs 提供的原厂程序，再填写安装目录。随包分发其专有组件需要 SnowLumaDevs 事先书面授权。
        </p>
        <p class="muted"><a href="https://github.com/SnowLuma" target="_blank" rel="noopener noreferrer">查看 SnowLuma 作者主页</a></p>
        <form class="setup" @submit.prevent="saveSnowSettings">
          <fieldset class="qq-config" :disabled="controlsDisabled">
            <label>外部 SnowLuma 目录<input v-model="snowDirectory" maxlength="1024" :disabled="snowOwned" placeholder="包含 index.mjs 与 node.exe 的目录"></label>
            <label>QQ 程序路径<input v-model="qqExecutable" maxlength="1024" :disabled="snowOwned" placeholder="选择你自行安装的 QQ.exe"></label>
            <label>SnowLuma WebUI 密码<input v-model="webuiPassword" type="password" maxlength="512" autocomplete="new-password"
              :placeholder="snowSettings?.passwordSaved ? '已保存，留空保持' : '新实例至少 8 位'" :disabled="clearWebuiPassword"></label>
            <label v-if="snowSettings?.passwordSaved" class="check"><input v-model="clearWebuiPassword" type="checkbox">清除已保存密码</label>
            <button type="submit" class="button">保存 SnowLuma 设置</button>
          </fieldset>
        </form>
        <dl class="metrics">
          <div><dt>实际使用目录</dt><dd>{{ status.snowlumaDirectory || snowSettings?.directory || '未选择' }}</dd></div>
          <div><dt>注入确认</dt><dd>{{ status.injectionConfirmed ? '本次已确认' : '尚未确认' }}</dd></div>
          <div><dt>SnowLuma 进程</dt><dd>{{ status.snowlumaProcessCount == null ? '待确认' : status.snowlumaProcessCount + ' 个' }}</dd></div>
          <div><dt>Cetvia 启动的服务</dt><dd>{{ status.snowlumaOwned ? 'SnowLuma' : '无 SnowLuma' }} / {{ status.qqOwned ? 'QQ' : '无 QQ' }}</dd></div>
        </dl>
        <div class="controls">
          <button class="button primary" type="button" :disabled="controlsDisabled || snowCooldown > 0 || snowSettings?.source === 'missing'" @click="startSnowluma">
            {{ operation === 'snow-start' ? '正在连接…' : '一键连接 SnowLuma 与 QQ' }}
          </button>
          <button class="button" type="button" :disabled="controlsDisabled || !snowOwned" @click="stopSnowluma">停止 Cetvia 启动的 SnowLuma / QQ</button>
          <button class="button" type="button" :disabled="controlsDisabled || !status.webUiPortOpen" @click="openSetup">打开 SnowLuma 设置</button>
        </div>
        <p v-if="snowCooldown" class="muted">连接失败后暂停自动重试，请在 {{ snowCooldown }} 秒后重试。</p>
        <p class="muted">首次修改密码、接受协议、二次验证和 QQ 扫码需要在 SnowLuma 或 QQ 自己的窗口完成。已有 QQ 不会重复启动；停止仅影响本次由 Cetvia 拉起的进程。</p>
      </div>
    </AppCard>
    <CetviaQqTools v-if="status?.mode === 'bundled' && savedSettings && cetvia?.qqTool"
      :available="Boolean(toolAvailable)" :settings="savedSettings" />
    <CetviaExternalSend v-if="status?.mode === 'external' && cetvia?.qqExternalSend"
      :available="status.bridgeHealthy === true" :sender-id="status.qqUserId ?? ''" />
  </div>
</template>

<style scoped>
.qq-config { padding: 12px 0 0; border: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
.qq-config label { display: grid; gap: 5px; min-width: 0; }
.qq-config :is(input, select, textarea):not([type='checkbox']) { width: 100%; min-width: 0; border: 1px solid var(--wc-line); border-radius: 7px; padding: 7px 9px; background: #142c46; color: var(--wc-ink); font: inherit; }
.qq-config label.check { display: flex; align-items: center; }
.qq-config button { justify-self: start; }
@media (max-width: 640px) { .qq-config { grid-template-columns: 1fr; } }
.qq-page { max-width: 1000px; color: var(--wc-ink); }
.status-row, .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.status-row { justify-content: space-between; margin-top: 10px; }
.repair-link { color: var(--wc-focus); font-size: var(--wc-font-sm); text-underline-offset: .2em; }
.pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  padding: 3px 11px;
  color: var(--wc-ink-2);
  background: rgba(5, 27, 48, 0.38);
  border: 1px solid var(--wc-line);
  border-radius: 99px;
  font-size: var(--wc-font-sm);
  font-weight: 650;
}
.pill::before { width: 6px; height: 6px; border-radius: 50%; background: currentColor; content: ''; }
.pill[data-state="connected"] { color: var(--wc-ok); }
.pill[data-state="login-required"], .pill[data-state="degraded"], .error { color: var(--wc-warn); }
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(145px, 100%), 1fr));
  gap: 8px;
  margin: 11px 0 6px;
}
.metrics div { min-width: 0; padding: 8px 10px; border: 1px solid var(--wc-line); border-radius: 8px; background: rgba(6, 34, 63, 0.28); }
.metrics dt, .muted, .extra summary { color: var(--wc-ink-2); font-size: var(--wc-font-sm); }
.metrics dd { margin: 5px 0 0; color: var(--wc-ink); font-size: var(--wc-font-md); overflow-wrap: anywhere; }
.extra { margin: 10px 0 4px; }
.extra summary { width: fit-content; padding-block: 5px; cursor: pointer; }
.message { margin: 8px 0; font-size: var(--wc-font-md); line-height: 1.65; overflow-wrap: anywhere; }
.diagnostics { padding-left: 22px; color: var(--wc-warn); line-height: 1.65; }
.setup { display: grid; gap: 13px; padding: 10px 0 5px; }
.field-title { display: block; margin-bottom: 6px; color: var(--wc-ink); font-size: var(--wc-font-md); }
.muted { margin: 6px 0 0; line-height: 1.6; }
.button, .port {
  min-height: 34px;
  padding: 5px 10px;
  border: 1px solid rgba(160, 200, 245, 0.38);
  border-radius: var(--wc-radius-sm);
  background: rgba(8, 34, 62, 0.45);
  color: var(--wc-ink);
  font: inherit;
  font-size: var(--wc-font-sm);
}
.button { cursor: pointer; }
.button:hover:enabled { background: var(--wc-warm); }
.button.primary, .button[aria-pressed="true"] { background: #28578e; border-color: #86abd7; }
.button.primary:hover:enabled, .button[aria-pressed="true"]:hover:enabled { background: #33679d; }
.button.stop { color: #ffcbc5; }
.button:disabled, .port:disabled { opacity: 0.58; cursor: default; }
.button:focus-visible, .port:focus-visible, .extra summary:focus-visible { outline: 2px solid #aed3ff; outline-offset: 2px; }
.port { width: 95px; }
.port[aria-invalid="true"] { border-color: var(--wc-warn); }
</style>
