<script setup lang="ts">
import { computed, onActivated, onMounted, ref } from 'vue'
import { panelModeSet, panelRestart, panelSnowlumaAction, panelWake } from '@/api/endpoints'
import { showToast } from '@/components/toast'
import { useStatusStore } from '@/stores/status'
import { usePanelRefresh } from '@/api/panelReads'
import AppCard from '@/components/AppCard.vue'
import AppToggle from '@/components/AppToggle.vue'
import FieldRow from '@/components/FieldRow.vue'
import CetviaProfileAvatar from '@/components/CetviaProfileAvatar.vue'
import { useProfileStore } from '@/stores/profile'
import { qqEnabled } from '@/stores/qqIntegration'

const status = useStatusStore()
const profile = useProfileStore()

onMounted(() => {
  void status.refresh()
})
onActivated(() => void status.refresh())
usePanelRefresh(() => void status.refresh(true))

const conn = computed(() => status.conn)
const ctx = computed(() => status.context)
const act = computed(() => status.activity)
const snow = computed(() => status.snowluma)
const mem = computed(() => status.starmapStats)

// —— hero 卡（数据映射照旧版 renderStatus，字段名不变）——
const moodWord = computed(() => {
  const m = ctx.value && ctx.value.mood ? Number(ctx.value.mood.mood) || 0 : 0
  if (m >= 75) return '开心'
  if (m >= 55) return '平稳'
  if (m >= 35) return '有点低落'
  return '不太说话'
})
const snowText = computed(() => {
  const s = snow.value
  if (!s) return '读不到'
  if (s.connected) return '已连接'
  if (s.processes) return '进程在、端口没起'
  return '没在跑'
})
const modeText = computed(() => {
  const m = status.mode
  if (m === 'silent') return '静默（只听不回）'
  if (m === 'reserved2') return '二代'
  return '正常（会说话）'
})

// —— 8 个 stat ——
const cards = computed<Array<[string, string]>>(() => [
  ['桥接', conn.value ? '在线' : '离线'],
  ['DSH', conn.value && conn.value.dshReady ? '就绪' : '未就绪'],
  ...(qqEnabled.value ? [['SnowLuma', snowText.value] as [string, string]] : []),
  ['模式', status.silent ? '静默（只听不回）' : '正常（会说话）'],
  ['累', String((conn.value && conn.value.body ? conn.value.body.fatigue : 0)) + '/100'],
  ['睡眠债', String((conn.value && conn.value.body ? conn.value.body.debtHours : 0)) + ' 小时'],
  ['记忆事实', String(mem.value.memories || 0) + ' 条'],
  ['原话底账', String(mem.value.messages || 0) + ' 条'],
])

// —— 上下文进度条 ——
const ctxInfo = computed(() => {
  const c = ctx.value && ctx.value.context
  if (!c) {
    return { hasData: false, pct: 0, color: '', busy: false, turns: 0, tokens: '0', limit: '0', persona: 0, memoryFile: 0, rotations: 0 }
  }
  const pct = Math.min(100, Number(c.percent) || 0)
  const color = pct >= 85 ? '#d9534f' : pct >= 70 ? '#e7a33e' : '#5cb85c'
  return {
    hasData: true,
    pct,
    color,
    busy: !!ctx.value.busy,
    turns: c.turns || 0,
    tokens: (c.tokens || 0).toLocaleString(),
    limit: (c.limit || 0).toLocaleString(),
    persona: (ctx.value.sizes && ctx.value.sizes.persona) || 0,
    memoryFile: (ctx.value.sizes && ctx.value.sizes.memoryFile) || 0,
    rotations: (ctx.value.rotations && ctx.value.rotations.count) || 0,
  }
})

// —— 心情 / 活动行 ——
const DIM_NAMES: Record<string, string> = {
  joy: '开心',
  steady: '踏实',
  sweet: '甜蜜',
  ache: '心疼',
  worry: '担心',
  sad: '难过',
  jealous: '吃醋',
}
const moodTop = computed(() => {
  const m = ctx.value && ctx.value.mood
  if (!m) return ''
  const dims = m.dims && typeof m.dims === 'object' ? m.dims : {}
  const top = Object.entries(dims as Record<string, unknown>)
    .filter(([, v]) => typeof v === 'number' && v >= 55)
    .sort((a, b) => (b[1] as number) - (a[1] as number))
    .slice(0, 2)
    .map(([k]) => DIM_NAMES[k] || k)
  return top.join('、')
})
const moodText = computed(() => {
  const m = ctx.value && ctx.value.mood
  if (!m) return '读不到心情'
  const b = (ctx.value && ctx.value.body) || {}
  return '心情 ' + m.mood + ' · 精力 ' + m.energy + ' · 想念 ' + m.bond +
    ' · 累 ' + (b.fatigue || 0) + ' · 睡债 ' + (b.debtHours || 0) + 'h'
})
const moodReason = computed(() => {
  const m = ctx.value && ctx.value.mood
  return (m && m.reason) || ''
})
const actLines = computed<string[]>(() => {
  const a = (act.value && act.value.activity) || []
  const lines = (Array.isArray(a) ? a : []).slice(0, 5).map((line: unknown) => String(line).slice(0, 90))
  const calls = (act.value && act.value.calls) || []
  if (Array.isArray(calls) && calls.length) {
    lines.push('最近工具：' + calls.slice(0, 4).map((x: any) => String(x.tool) + (x.error ? '（失败）' : '')).join(' → '))
  }
  return lines
})

// 降级提示：哪些块读不到
const degradedNotice = computed(() => {
  const keys = Object.keys(status.errors)
  if (!keys.length) return ''
  return '部分数据暂时无法更新（' + keys.join('、') + '）。'
})

// —— 动作按钮（接口与参数照旧版 renderStatus）——
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function wake() {
  try {
    await panelWake()
    void status.refresh(true)
    showToast('叫她去了，等她说第一句')
  } catch (e) {
    showToast('唤醒失败：' + msg(e), 'error')
  }
}

const snowBusy = ref('')
async function snowAct(action: 'start' | 'restart' | 'stop') {
  snowBusy.value = action
  try {
    await panelSnowlumaAction(action)
    showToast(action === 'stop' ? '已停止 SnowLuma' : 'SnowLuma ' + (action === 'restart' ? '重启中…' : '启动中…'))
    window.setTimeout(() => void status.refresh(true), 6000)
  } catch (e) {
    showToast('操作失败：' + msg(e), 'error')
  } finally {
    snowBusy.value = ''
  }
}

function openWebui() {
  const port = snow.value && snow.value.webuiPort
  if (!port) {
    showToast('WebUI 没启动', 'error')
    return
  }
  window.open('http://127.0.0.1:' + port + '/', 'snowluma-webui', 'width=1180,height=860')
}

async function reconnect() {
  if (!window.confirm('重连会让桥接服务短暂中断，确定？')) return
  try {
    await panelRestart()
    status.expire()
    showToast('桥接重启中，看门狗会把它拉回来')
  } catch (e) {
    showToast('重连失败：' + msg(e), 'error')
  }
}

async function toggleSilent(next: boolean) {
  const mode = next ? 'silent' : 'active'
  try {
    await panelModeSet(mode)
    status.updateMode(mode)
    showToast(mode === 'silent' ? '已切到静默：她只看不回' : '已恢复正常：她会说话了')
  } catch (e) {
    showToast('切换失败：' + msg(e), 'error')
  }
}
</script>

<template>
  <div class="status-page">
    <div v-if="degradedNotice" class="degrade" role="status">{{ status.loaded ? '已过期 · ' : '' }}{{ degradedNotice }}</div>
    <div v-if="status.initiallyLoading" class="empty">读取中…</div>
    <template v-else>
      <!-- hero 卡 -->
      <section class="card hero">
        <CetviaProfileAvatar class="hero-ava" />
        <div class="hero-main">
          <div class="hero-name">{{ profile.displayName }} <span v-if="profile.subtitle" class="muted">· {{ profile.subtitle }}</span></div>
          <div v-if="profile.birthdayLabel" class="muted" data-testid="profile-birthday">生日 {{ profile.birthdayLabel }}<template v-if="profile.daysTogether !== null"> · 相伴第 {{ profile.daysTogether }} 天</template></div>
          <div class="muted">当下「{{ moodWord }}」</div>
        </div>
        <div class="hero-side">
          <div v-if="qqEnabled" class="hero-status">
            <span class="dot" :class="status.snowConnected ? 'ok' : 'off'"></span>
            {{ status.snowConnected ? 'QQ 在线' : 'QQ 未连接' }}
          </div>
          <div class="muted">{{ status.dshReady ? '大脑就绪' : '大脑未就绪' }} · {{ modeText }}</div>
        </div>
      </section>

      <!-- 8 stat -->
      <div class="grid">
        <div v-for="[k, v] in cards" :key="k" class="stat">
          <b>{{ v }}</b>
          <span>{{ k }}</span>
        </div>
      </div>

      <!-- 她在干什么 -->
      <AppCard title="她现在在干什么" hint="最近 8 条记录">
        <template v-if="actLines.length">
          <div v-for="(line, i) in actLines" :key="i" class="act-line">{{ line }}</div>
        </template>
        <div v-else class="act-line">还没有活动记录。</div>
        <div v-if="ctx && ctx.mood" class="row">
          <div class="lab">
            心情状态
            <span class="hint">{{ moodTop ? '现在偏「' + moodTop + '」' : '平稳' }}</span>
          </div>
          <div class="ctl"><span class="muted">{{ moodText }}</span></div>
        </div>
        <div v-if="moodReason" class="mood-reason">{{ moodReason }}</div>
      </AppCard>

      <!-- 上下文进度条 -->
      <AppCard
        v-if="ctxInfo.hasData"
        title="上下文"
        :hint="(ctxInfo.busy ? '她正在这一轮里' : '空闲') + ' · ' + ctxInfo.turns + ' 轮记录'"
      >
        <div class="row">
          <div class="lab">
            占用
            <span class="hint">人格卡 {{ ctxInfo.persona }} 字 · 记忆本 {{ ctxInfo.memoryFile }} 字 · 第 {{ ctxInfo.rotations }} 次更迭</span>
          </div>
          <div class="ctl ctl-end">
            <b class="tokens">{{ ctxInfo.tokens }} / {{ ctxInfo.limit }} tokens（{{ ctxInfo.pct }}%）</b>
          </div>
        </div>
        <div class="bar">
          <div :style="{ width: ctxInfo.pct + '%', background: ctxInfo.color }"></div>
        </div>
      </AppCard>

      <!-- 控制 -->
      <AppCard title="控制">
        <FieldRow label="唤醒她" hint="不等消息，直接让她醒来说话">
          <button class="btn primary" type="button" @click="wake">唤醒{{ profile.displayName }}</button>
        </FieldRow>
        <FieldRow v-if="qqEnabled" label="SnowLuma 网关" :hint="snowText + (snow && snow.webuiPort ? ' · WebUI ' + snow.webuiPort : '')">
          <button class="btn" type="button" :disabled="!!snowBusy" @click="snowAct('start')">启动</button>
          <button class="btn" type="button" :disabled="!!snowBusy" @click="snowAct('restart')">重启</button>
          <button class="btn" type="button" :disabled="!!snowBusy" @click="snowAct('stop')">停止</button>
          <button class="btn" type="button" :disabled="!(snow && snow.webuiPort)" @click="openWebui">登录 / 管理</button>
        </FieldRow>
        <div v-if="qqEnabled" class="row-note">
          登录态保存在 SnowLuma（data 目录）里，正常重启不用扫码；没上线时点上面「登录 / 管理」，在它自己的网页里扫一次即可。
        </div>
        <FieldRow label="重新连接" hint="桥接重启，看门狗 2 分钟内拉回来">
          <button class="btn" type="button" @click="reconnect">重连桥接</button>
        </FieldRow>
        <FieldRow v-if="qqEnabled" label="静默模式" hint="开启后她只看不回，不会往 QQ 发任何消息">
          <AppToggle :model-value="status.silent" @update:model-value="toggleSilent" />
        </FieldRow>
      </AppCard>

      <div class="acts">
        <button class="btn" type="button" @click="status.refresh(true)">刷新状态</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.status-page { container-type: inline-size; max-width: 1180px; margin: 0 auto; }
.empty { padding: 20px 0; color: var(--wc-muted); font-size: 13px; }
.degrade { margin-bottom: 14px; padding: 9px 14px; font-size: 12px; color: var(--wc-alert-ink); background: var(--wc-alert-bg); border: 1px solid var(--wc-alert-line); border-radius: var(--wc-radius-sm); }
.hero, .grid { background: var(--wc-panel); backdrop-filter: var(--wc-glass-filter); border: 1px solid var(--wc-line); border-radius: var(--wc-radius-lg); box-shadow: var(--wc-shadow); }
.hero { display: flex; align-items: center; flex-wrap: wrap; gap: 14px 20px; padding: clamp(16px, 2.5cqi, 26px); }
.hero-ava { width: 64px; height: 64px; border: 1px solid var(--wc-line); border-radius: 19px; }
.hero-main { flex: 1 1 180px; min-width: 0; overflow-wrap: anywhere; }
.hero-name { color: var(--wc-ink); font-size: clamp(21px, 3cqi, 28px); font-weight: 600; line-height: 1.35; }
.hero-name span { font-size: 14px; font-weight: 400; }
.hero-main>.muted, .hero-side .muted { font-size: 12px; margin-top: 4px; }
.hero-side { text-align: right; }
.hero-status { display: flex; align-items: center; justify-content: flex-end; gap: 7px; color: var(--wc-ink); font-size: 13px; }
.dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; }
.dot.ok { background: var(--wc-action); }
.dot.off { background: var(--wc-warn); }
.grid { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); overflow: hidden; margin-top: 16px; }
.stat { min-width: 0; padding: 14px clamp(12px, 2cqi, 22px); border-inline-end: 1px solid var(--wc-divider); }
.stat:nth-child(4n) { border-inline-end: 0; }
.stat:nth-child(n+5) { border-top: 1px solid var(--wc-divider); }
.stat b { display: block; font-size: clamp(17px, 2.2cqi, 22px); color: var(--wc-ink); font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.stat span { color: var(--wc-muted); font-size: 12px; }
.act-line { padding: 5px 0; font-size: 13px; color: var(--wc-ink-2); overflow-wrap: anywhere; }
.act-line + .act-line { border-top: 1px solid var(--wc-divider); }
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; padding: 12px 0; }
.lab { flex: 1 1 178px; font-size: 13px; color: var(--wc-ink-2); }
.hint, .mood-reason, .row-note { color: var(--wc-muted); font-size: 12px; }
.hint { display: block; margin-top: 3px; }
.mood-reason, .row-note { padding-bottom: 10px; }
.ctl { display: flex; flex: 1 1 140px; flex-wrap: wrap; min-width: 0; gap: 8px; }
.ctl-end { justify-content: flex-end; }
.tokens { color: var(--wc-ink); font-size: 14px; font-variant-numeric: tabular-nums; }
.bar { height: 5px; margin: 4px 0 14px; overflow: hidden; border-radius: 5px; background: var(--wc-warm); }
.bar > div { height: 100%; transition: width .32s ease; }
.acts { display: flex; justify-content: flex-end; margin-top: 14px; }
.btn { padding: 7px 13px; border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm); color: var(--wc-ink); background: var(--wc-control); font: inherit; font-size: 13px; cursor: pointer; }
.btn:hover:enabled { border-color: var(--wc-focus); }
.btn.primary { background: var(--wc-action); color: var(--wc-action-ink); font-weight: 600; text-shadow: none; }
.btn:disabled { opacity: .5; cursor: default; }
.muted { color: var(--wc-muted); }
:global(:root[data-surface-mode='transparent']) .status-page { text-shadow: var(--wc-text-shadow); }
@container (max-width: 630px) {
  .grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .stat:nth-child(2n) { border-inline-end: 0; }
  .stat:nth-child(n+3) { border-top: 1px solid var(--wc-divider); }
}
@container (max-width: 440px) {
  .hero-side { flex-basis: 100%; text-align: left; }
  .hero-status, .ctl-end { justify-content: flex-start; }
}
@media (prefers-reduced-motion: reduce) { .bar > div { transition: none; } }
</style>
