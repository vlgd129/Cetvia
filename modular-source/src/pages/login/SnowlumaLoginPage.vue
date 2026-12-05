<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, reactive, ref, watch } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import { useDocumentVisible } from '@/api/panelPolling'
import { panelSnowluma, panelSnowlumaAction } from '@/api/endpoints'
import { showToast } from '@/components/toast'
import AppCard from '@/components/AppCard.vue'
import FieldRow from '@/components/FieldRow.vue'

/**
 * 登录管理（SnowLuma 登录 / 管理视图，照旧版 showLoginView()）。
 *
 * 为什么不是 iframe：SnowLuma 前端是「根路径路由」的 SPA（登录后会跳 /console 这类路径），
 * 嵌进控制台里会 404，所以旧版和我这里都用「状态卡 + 一键开它的网页」——那个窗口登录一次就记住
 * （localStorage 存在 5099 源下）。如果只是想换 QQ 登录态，在它自己的网页里扫码即可。
 *
 * 首屏安全：snow 用完整初值 reactive 初始化，模板不会读到 undefined。
 */
interface SnowState {
  processes: number
  http3000: boolean
  ws3001: boolean
  webuiPort: number
  connected: boolean
}

const snow = reactive<SnowState>({
  processes: 0,
  http3000: false,
  ws3001: false,
  webuiPort: 0,
  connected: false,
})

const loading = ref(true)
const loaded = ref(false)
const error = ref('')
/** 'start' | 'restart' | 'stop' | '' */
const busy = ref('')

const REFRESH_MS = 60_000
let actionTimer: number | undefined

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function load() {
  loading.value = true
  try {
    const s = await panelSnowluma()
    snow.processes = Number(s.processes) || 0
    snow.http3000 = !!s.http3000
    snow.ws3001 = !!s.ws3001
    snow.webuiPort = Number(s.webuiPort) || 0
    snow.connected = !!s.connected
    error.value = ''
    loaded.value = true
    activation.markFresh()
  } catch (e) {
    error.value = '读不到 SnowLuma 状态：' + msg(e)
  } finally {
    loading.value = false
  }
}

const visible = useDocumentVisible()
const activation = usePanelActivation(load, { canRefresh: () => visible.value && !busy.value })
watch([activation.active, visible], ([active, shown], _, cleanup) => {
  if (!active || !shown) return
  void activation.refresh()
  const timer = setInterval(() => {
    if (!busy.value) void activation.refresh()
  }, REFRESH_MS)
  cleanup(() => clearInterval(timer))
})
function clearActionTimer() {
  if (actionTimer !== undefined) window.clearTimeout(actionTimer)
  actionTimer = undefined
}
onDeactivated(clearActionTimer)
onBeforeUnmount(clearActionTimer)

// —— 状态卡派生值（文案照旧版 showLoginView）——
const gatewayText = computed(() => {
  if (!loaded.value) return error.value ? '读不到' : '读取中…'
  if (snow.connected) return '已连接'
  return snow.processes ? '进程在、端口没起' : '没在跑'
})
const port = computed(() => snow.webuiPort || 5099)
const portText = computed(() =>
  snow.webuiPort ? String(snow.webuiPort) + '（在监听）' : String(port.value) + '（没在监听）',
)
const loginText = computed(() =>
  snow.connected ? '在线（重启不用扫码）' : '未连接',
)

function openWebui() {
  if (!snow.webuiPort) {
    showToast('WebUI 没启动（' + port.value + ' 连不上），先点「启动」', 'error')
    return
  }
  // 与旧版一致：独立窗口 + 固定窗口名，那个窗口登录一次就记住
  window.open('http://127.0.0.1:' + snow.webuiPort + '/', 'snowluma-webui', 'width=1180,height=860')
}

/** 启停网关：会启动/杀掉外部进程，点之前先问一句（旧版没有确认，这是本页新增的安全门） */
async function act(action: 'start' | 'restart' | 'stop') {
  const label = action === 'start' ? '启动' : action === 'restart' ? '重启' : '停止'
  const warn =
    action === 'stop'
      ? '停止后 QQ 会下线，她就不在线了。'
      : action === 'restart'
        ? '重启会让 QQ 断十几秒。'
        : '启动会拉起外部网关进程（3000 / 3001 / WebUI）。'
  if (!window.confirm(warn + '确定' + label + ' SnowLuma？')) return
  busy.value = action
  try {
    await panelSnowlumaAction(action)
    showToast(
      action === 'stop' ? '已停止 SnowLuma' : 'SnowLuma ' + (action === 'restart' ? '重启中…' : '启动中…'),
    )
    // 与旧版一致：6 秒后再读一次（只读 GET，安全）
    activation.invalidate()
    clearActionTimer()
    actionTimer = window.setTimeout(() => {
      actionTimer = undefined
      if (activation.active.value && visible.value) void activation.refresh(true)
    }, 6000)
  } catch (e) {
    showToast('操作失败：' + msg(e), 'error')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div>
    <div v-if="loading && !loaded" class="empty">读取中…</div>
    <div v-else-if="!loaded && error" class="empty">{{ error }}</div>
    <template v-else>
      <div v-if="error" class="degrade">{{ error }}（显示的是上一次读到的状态）</div>

      <AppCard title="QQ 登录 / 管理" hint="登录态存在 SnowLuma 的 data 目录，正常重启不用扫码">
        <FieldRow label="SnowLuma 网关">
          <span class="val" :class="snow.connected ? 'ok' : 'bad'">{{ gatewayText }}</span>
        </FieldRow>
        <FieldRow label="WebUI 端口" hint="登录 / 管理网页用的本地端口">
          <span class="val">{{ portText }}</span>
        </FieldRow>
        <FieldRow label="QQ 登录态" hint="在线说明那个窗口的登录态还有效">
          <span class="val" :class="snow.connected ? 'ok' : 'bad'">{{ loginText }}</span>
        </FieldRow>
        <FieldRow label="进程与端口" hint="3000 = OneBot HTTP，3001 = 反向 WS">
          <span class="val">
            node 进程 {{ snow.processes }} 个 · 3000 {{ snow.http3000 ? '通' : '不通' }} · 3001
            {{ snow.ws3001 ? '通' : '不通' }}
          </span>
        </FieldRow>
      </AppCard>

      <AppCard title="SnowLuma 操作" hint="第一次要输密码（你自己设的），之后那个窗口会记住">
        <FieldRow label="打开它的网页" hint="在它自己的窗口里扫码 / 输密码">
          <button class="btn primary" type="button" :disabled="!!busy" @click="openWebui">打开登录页</button>
          <button class="btn" type="button" :disabled="!!busy" @click="act('start')">启动</button>
          <button class="btn" type="button" :disabled="!!busy" @click="act('restart')">重启</button>
          <button class="btn danger" type="button" :disabled="!!busy" @click="act('stop')">停止</button>
        </FieldRow>
        <div class="note">
          为什么不把它的网页嵌进控制台：SnowLuma 的前端是根路径路由的 SPA（登录后会跳到 /console
          这类路径），嵌进来会 404。开独立窗口最稳，而且那个窗口登录一次就记住。
        </div>
      </AppCard>

      <div class="acts">
        <span class="refresh-note">本页显示时每 60 秒刷新网关状态，切回时优先保留上次结果。</span>
        <button class="btn" type="button" :disabled="loading || !!busy" @click="activation.refresh(true)">刷新状态</button>
        <router-link class="btn" to="/status">返回状态页</router-link>
      </div>
    </template>
  </div>
</template>

<style scoped>
.empty {
  color: var(--wc-muted-2);
  font-size: 13px;
  padding: 20px 0;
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
.val {
  font-size: 12.5px;
  color: var(--wc-ink-2);
}
.val.ok {
  color: var(--wc-ok);
}
.val.bad {
  color: var(--wc-danger);
}
.note {
  font-size: 12px;
  color: var(--wc-muted-2);
  line-height: 1.8;
  padding: 10px 0 6px;
}
.acts {
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 10px;
  margin-top: 16px;
  flex-wrap: wrap;
}
.refresh-note {
  margin-right: auto;
  font-size: 11.5px;
  color: var(--wc-muted-2);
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
  text-decoration: none;
  display: inline-block;
  transition: filter 0.12s, background 0.12s;
}
.btn:hover {
  background: var(--wc-warm);
}
.btn.primary {
  background: linear-gradient(180deg, #7ba5da, var(--wc-accent));
  border-color: var(--wc-accent-deep);
  color: #fff;
}
.btn.primary:hover {
  filter: brightness(1.05);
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
