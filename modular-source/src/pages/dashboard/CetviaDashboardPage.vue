<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue'
import { cetvia } from '@/cetvia'
import { useProfileStore } from '@/stores/profile'
import { apiClient } from '@/api/client'
import { usePanelRefresh } from '@/api/panelReads'
import { createPanelPolling } from '@/api/panelPolling'
import { formatMoney, formatTokens, formatWallet, type AccountBalance, type UsageSnapshot } from './types'

const data = ref<UsageSnapshot | null>(null)
const profile = useProfileStore()
const account = ref<AccountBalance | null>(null)
const loading = ref(false)
const hours = ref(24)
const error = ref('')
const balanceError = ref('')
let generation = 0
const time = (value?: number | null) => value ? new Date(value).toLocaleString('zh-CN', { hour12:false }) : '尚未读取'
const money = (value?: number | null) => formatMoney(value, data.value?.currency)
const total = computed(() => data.value?.totals)
const windowTotal = computed(() => data.value?.series?.totals)
const cacheRate = computed(() => {
  const b = total.value
  if (b?.cacheHit == null || b?.cacheMiss == null || b?.cacheWrite == null) return '—'
  const input = b.cacheHit+b.cacheMiss+b.cacheWrite
  return input > 0 ? (100*b.cacheHit/input).toFixed(1)+'%' : '—'
})
const bars = computed(() => {
  const rows = data.value?.series?.buckets ?? []
  const max = Math.max(1,...rows.map(r=>r.tokens ?? 0))
  return rows.map(row=>({ ...row, height: (row.tokens ?? 0)/max*100 }))
})
// PIE_V1（2026-11-30 主人要求）：累计 Token 构成饼图（输入命中 / 输入未命中 / 输出）
const pieSlices = computed(() => {
  const b = total.value
  if (!b) return []
  const hit = Number(b.cacheHit) || 0
  const miss = (Number(b.cacheMiss) || 0) + (Number(b.cacheWrite) || 0)
  const out = Number(b.output) || 0
  const sum = hit + miss + out
  if (!sum) return []
  return [
    { key: 'hit', label: '输入 · 缓存命中', value: hit, color: '#6fc3d8' },
    { key: 'miss', label: '输入 · 未命中', value: miss, color: '#f0b46a' },
    { key: 'out', label: '输出', value: out, color: '#9a8cf0' },
  ].filter(s => s.value > 0).map(s => ({ ...s, percent: s.value / sum }))
})
const pieArcs = computed(() => {
  const C = 2 * Math.PI * 54
  let acc = 0
  return pieSlices.value.map(s => {
    const len = s.percent * C
    const arc = { ...s, dash: `${len} ${C - len}`, offset: -acc }
    acc += len
    return arc
  })
})
const rangeLabel = computed(()=>hours.value===1?'最近 1 小时':hours.value===24?'最近 24 小时':hours.value===168?'最近 7 天':'最近 30 天')
const balanceReady = computed(()=>account.value?.status==='ready')
const balanceWallets = computed(()=>[
  ...(account.value?.wallets ?? []).map((wallet,i)=>({...wallet,id:'normal'+i,label:'充值余额'})),
  ...(account.value?.bonusWallets ?? []).map((wallet,i)=>({...wallet,id:'bonus'+i,label:'赠金余额'})),
])

async function readBrowser(): Promise<UsageSnapshot> {
  if (!apiClient.baseUrl || !apiClient.token) return { ok:true, empty:true, message:'请先连接本机桥接，读取'+profile.displayName+'的真实用量。' }
  const [summary,series,recent] = await Promise.all([
    apiClient.request('/api/tokens/summary?limit=100'), apiClient.request('/api/tokens/series?hours='+hours.value+'&buckets=48'), apiClient.request('/api/tokens/recent?limit=30'),
  ])
  const normalize = (r: Record<string,any> = {}) => ({ tokens:r.totalTokens??r.tokens??null,input:r.inputTokens??null,
    output:r.buckets?.output??r.output??null,cacheHit:r.buckets?.cacheHit??r.cacheHit??null,
    cacheMiss:r.buckets?.cacheMiss??r.cacheMiss??null,cacheWrite:r.buckets?.cacheWrite??r.cacheWrite??null,
    cost:r.cost??null,turns:typeof r.turns==='number'?r.turns:null,steps:r.steps??null })
  return {ok:true,source:'bridge',updatedAt:Date.now(),currency:summary.currency,totals:normalize(summary.totals),
    series:{from:series.from,to:series.to,bucketMs:series.bucketMs,totals:normalize(series.totals),buckets:series.buckets.map((r:Record<string,any>)=>({...normalize(r),at:r.t}))},
    recent:recent.entries.map((r:Record<string,any>)=>({...normalize(r),at:r.time,key:r.key,model:r.model,turn:r.turn,step:r.step})),
    conversations:summary.conversations.map((r:Record<string,any>)=>({...normalize(r),key:r.key,models:r.models})),
    message:'Token 来自 DSH 实测；花费按桥接价目表估算，真实余额单独查询。时间段统计仅含可定位时间的记录。'}
}
async function readBalance() {
  try {
    let result: AccountBalance
    if (cetvia?.usageBalance) result = await cetvia.usageBalance()
    else if (apiClient.baseUrl && apiClient.token) {
      const body = await apiClient.request('/api/tokens/balance')
      const balance = body.balance ?? body
      result = {
        ok: true,
        status: balance.status === 'ready' ? 'ready' : 'unavailable',
        wallets: balance.value ?? [],
        bonusWallets: balance.bonusWallets ?? [],
        updatedAt: Date.now(),
        message: 'DSH 暂未返回真实余额。',
      }
    } else {
      result = { ok: true, status: 'unavailable', message: '连接当前' + profile.displayName + '的桥接后，可读取同一 DSH 账号余额。' }
    }
    balanceError.value = result.ok ? '' : result.message ?? '余额读取失败。'
    if (result.ok || !account.value) account.value = result
  } catch {
    balanceError.value = '余额读取失败，请检查桥接连接；不会把失败显示为零余额。'
  }
}
async function read() {
  const ticket=++generation
  loading.value=!data.value
  try {
    const result = cetvia?.usageDashboard ? await cetvia.usageDashboard({hours:hours.value}) : await readBrowser()
    if(ticket!==generation) return
    error.value=result.ok?'':result.message??'用量读取失败。'
    if(result.ok || !data.value) data.value=result
  } catch { if(ticket===generation) error.value='无法读取本机桥接。请检查桥接是否运行；上次数据会保留。' }
  finally { if(ticket===generation) loading.value=false }
}
const usagePolling = createPanelPolling({ read })
const balancePolling = createPanelPolling({ read: readBalance, interval: 60_000 })
const pollers = [usagePolling, balancePolling]
function visibility() {
  for (const poller of pollers) poller.visibility(!document.hidden)
}
function activate() {
  for (const poller of pollers) poller.activate()
}
function deactivate() {
  for (const poller of pollers) poller.deactivate()
}
function refresh() {
  void usagePolling.refresh(true)
  void balancePolling.refresh()
}
function changeRange() {
  generation++
  if (data.value) data.value = { ...data.value, series: null }
  void usagePolling.refresh(true)
}
usePanelRefresh(refresh)
onMounted(() => {
  visibility()
  document.addEventListener('visibilitychange', visibility)
  activate()
})
onActivated(activate)
onDeactivated(deactivate)
onUnmounted(() => {
  deactivate()
  document.removeEventListener('visibilitychange', visibility)
})
</script>

<template>
  <section class="dashboard" aria-label="用量与余额仪表盘">
    <header class="dash-head"><h2 class="dash-title">用量与余额</h2>
      <div class="dash-actions"><span class="live" :class="{offline:error}">{{ error ? (data?.updatedAt ? '数据已过期' : '读取失败') : '每 3 秒更新' }}</span>
        <button type="button" :disabled="loading" @click="refresh">刷新</button></div>
    </header>
    <p v-if="error" class="notice warning" role="alert">{{ error }} <router-link to="/login">检查连接</router-link></p>
    <p v-if="loading" class="notice" role="status">正在读取 DSH 实测用量…</p>
    <div class="metrics" role="group" aria-label="用量摘要">
      <article class="metric"><span>累计 Token</span><strong>{{ formatTokens(total?.tokens) }}</strong><small>输入 {{ formatTokens(total?.input) }} · 输出 {{ formatTokens(total?.output) }}</small></article>
      <article class="metric"><span>{{ rangeLabel }} Token</span><strong>{{ formatTokens(windowTotal?.tokens) }}</strong><small>{{ formatTokens(windowTotal?.steps) }} 次请求 · {{ formatTokens(windowTotal?.turns) }} 轮对话</small></article>
      <article class="metric"><span>累计估算花费</span><strong>{{ money(total?.cost) }}</strong><small>当前时段 {{ money(windowTotal?.cost) }} · 非账单扣款</small></article>
      <article class="metric"><span>输入缓存命中率</span><strong>{{ cacheRate }}</strong><small>缓存命中 {{ formatTokens(total?.cacheHit) }} Token</small></article>
    </div>
    <div class="main-grid">
      <article class="surface trend"><div class="section-head"><div><h2>Token 消耗趋势</h2><small>{{ rangeLabel }} · 按请求记录汇总</small></div>
        <select v-model.number="hours" aria-label="统计时间段" @change="changeRange"><option :value="1">最近 1 小时</option><option :value="24">最近 24 小时</option><option :value="168">最近 7 天</option><option :value="720">最近 30 天</option></select></div>
        <div v-if="bars.length" class="chart" role="img" :aria-label="rangeLabel+' Token 用量柱状图'"><div v-for="(bar,index) in bars" :key="index" class="bar-slot" :title="time(bar.at)+' · '+formatTokens(bar.tokens)+' Token'"><div class="bar" :style="{height:Math.max(bar.height,0.6)+'%'}"></div></div></div>
        <div v-else class="empty">{{ data?.empty?'本实例还没有用量记录。':'等待可用的时间段数据。' }}</div>
        <div class="chart-labels"><span>{{ time(data?.series?.from) }}</span><span>{{ time(data?.series?.to) }}</span></div>
        <p class="footnote">{{ data?.message ?? '连接桥接后即可查看'+profile.displayName+'的用量。' }}</p>
      </article>
      <article class="surface wallet"><div class="section-head"><h2>DSH 账号余额</h2><span class="wallet-tag" :class="{ 'wallet-ready': balanceReady }">{{ balanceReady ? '真实余额' : '待获取' }}</span></div>
        <template v-if="balanceReady"><div v-for="wallet in balanceWallets" :key="wallet.id" class="wallet-line"><span>{{ wallet.label }} · {{ wallet.currency }}</span><strong>{{ formatWallet(wallet.balance,wallet.currency) }}</strong></div>
          <p v-if="!balanceWallets.length" class="empty">账号返回了空钱包列表。</p></template>
        <p v-else class="balance-unavailable">{{ balanceError || account?.message || '正在读取账号余额…' }}</p>
        <p v-if="balanceError && balanceReady" class="warning" role="status">{{ balanceError }} 上次余额已过期。</p>
        <p v-if="balanceReady" class="footnote">每 60 秒查询充值余额与赠金。</p><small class="updated">余额更新：{{ time(account?.updatedAt) }}</small>
      </article>
    </div>
    <article class="surface"><div class="section-head"><div><h2>Token 构成</h2><small>累计用量</small></div></div>
      <div v-if="pieSlices.length" class="donut-wrap">
        <svg class="donut" viewBox="0 0 140 140" role="img" aria-label="Token 构成饼图">
          <circle cx="70" cy="70" r="54" fill="none" stroke="rgba(120,170,210,.20)" stroke-width="20" />
          <circle v-for="arc in pieArcs" :key="arc.key" cx="70" cy="70" r="54" fill="none" :stroke="arc.color"
            stroke-width="20" :stroke-dasharray="arc.dash" :stroke-dashoffset="arc.offset"
            transform="rotate(-90 70 70)" stroke-linecap="butt" />
          <text x="70" y="66" text-anchor="middle" class="donut-num">{{ formatTokens(total?.tokens) }}</text>
          <text x="70" y="84" text-anchor="middle" class="donut-cap">Token</text>
        </svg>
        <ul class="legend">
          <li v-for="slice in pieSlices" :key="slice.key"><i :style="{ background: slice.color }"></i>
            <span>{{ slice.label }}</span><b>{{ (slice.percent * 100).toFixed(1) }}%</b><small>{{ formatTokens(slice.value) }}</small></li>
        </ul>
      </div>
      <p v-else class="empty">还没有用量记录，暂时画不出构成。</p>
      <p class="footnote">命中/未命中按 DSH 上报的 input token 明细拆分；输出为生成 token。</p>
    </article>
    <article class="surface"><div class="section-head"><h2>最近请求</h2><small>用量更新：{{ time(data?.updatedAt) }}</small></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="最近请求明细"><table><thead><tr><th>时间 / 会话</th><th>模型</th><th>Token</th><th>缓存命中</th><th>输出</th><th>估算花费</th></tr></thead>
      <tbody><tr v-for="(row,index) in data?.recent ?? []" :key="index"><td>{{ time(row.at) }}<small>{{ row.key || '未归属会话' }}</small></td><td>{{ row.model || '未提供' }}<small v-if="row.turn!=null">第 {{ row.turn }} 轮 · 步骤 {{ row.step ?? '—' }}</small></td><td>{{ formatTokens(row.tokens) }}</td><td>{{ formatTokens(row.cacheHit) }}</td><td>{{ formatTokens(row.output) }}</td><td>{{ money(row.cost) }}</td></tr></tbody></table></div>
      <p v-if="!data?.recent?.length" class="empty">暂无请求明细。{{ profile.displayName }}完成模型调用后，这里会自动出现记录。</p>
    </article>
    <article v-if="data?.conversations?.length" class="surface"><div class="section-head"><h2>各会话用量</h2><small>累计 Token 与估算花费</small></div><div class="table-wrap" tabindex="0" role="region" aria-label="各会话用量明细"><table><thead><tr><th>会话</th><th>模型</th><th>Token</th><th>估算花费</th></tr></thead><tbody><tr v-for="row in data.conversations" :key="row.key"><td>{{ row.key }}</td><td>{{ row.models.join(' / ') || '未提供' }}</td><td>{{ formatTokens(row.tokens) }}</td><td>{{ money(row.cost) }}</td></tr></tbody></table></div></article>
  </section>
</template>

<style scoped>
.dashboard {
  --dash-gap: clamp(12px, 2.1cqi, 20px);
  --dash-padding: clamp(16px, 2.4cqi, 24px);
  display: grid;
  gap: var(--dash-gap);
  min-width: 0;
  max-width: 1320px;
  margin: 0 auto;
  color: var(--wc-ink);
  container-type: inline-size;
}

.dash-head, .dash-actions, .section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.dash-head { margin-block: 2px 4px; }

h2 {
  margin: 0;
  color: var(--wc-ink);
  line-height: 1.25;
  font-weight: 650;
}

.dash-title {
  font: 600 clamp(27px, 3.8cqi, 40px)/1.24 var(--wc-display);
  letter-spacing: .01em;
  text-shadow: var(--wc-text-shadow);
}

h2 { font-size: var(--wc-font-xl); }

button, select {
  min-height: 36px;
  padding: 7px 12px;
  background: var(--wc-panel-solid);
  color: var(--wc-ink);
  border: 1px solid color-mix(in srgb, var(--wc-ink-2) 35%, transparent);
  border-radius: var(--wc-radius-sm);
  font: inherit;
  font-size: var(--wc-font-sm);
}

button { cursor: pointer; }
button:hover:not(:disabled), select:hover { background: color-mix(in srgb, var(--wc-bg) 58%, var(--wc-accent)); }
button:disabled { opacity: .56; cursor: default; }

button:focus-visible, select:focus-visible, .notice a:focus-visible, .table-wrap:focus-visible {
  outline: 2px solid var(--wc-ink-2);
  outline-offset: 3px;
}

.live, .wallet-tag {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--wc-ink-2);
  white-space: nowrap;
  font-size: var(--wc-font-xs);
}

.live::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #83d6be;
}

.live.offline { color: #ffd4a4; }
.live.offline::before { background: #f1bb7d; }
.wallet-ready { color: #b1e5d3; }

.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.metrics, .surface {
  min-width: 0;
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  box-shadow: var(--wc-shadow);
  text-shadow: var(--wc-text-shadow);
}

.surface { padding: var(--dash-padding); }
.metric {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: clamp(17px, 2.2cqi, 26px);
}
.metric + .metric { border-inline-start: 1px solid var(--wc-line); }
.metric:first-child strong { color: var(--wc-champagne); }
.metric:first-child { border-start-start-radius: inherit; background: linear-gradient(125deg, rgb(232 211 162 / .09), transparent 77%); }
.metric > span, .wallet-line span { color: var(--wc-ink-2); font-size: var(--wc-font-sm); }
.metric small { margin-top: auto; color: var(--wc-muted); font-size: var(--wc-font-xs); line-height: 1.55; }

.metric strong, .wallet-line strong {
  font-family: var(--wc-display);
  font-size: clamp(28px, 3.7cqi, 44px);
  font-weight: 500;
  letter-spacing: -.035em;
  font-variant-numeric: tabular-nums;
  line-height: 1.13;
  overflow-wrap: anywhere;
}

.main-grid {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(235px, 1fr);
  gap: var(--dash-gap);
}

.section-head { margin-bottom: 18px; }
.section-head small, .updated { font-size: var(--wc-font-xs); color: var(--wc-ink-2); line-height: 1.55; }
.section-head h2 + small { display: block; margin-top: 4px; }

.chart {
  height: clamp(144px, 18cqi, 216px);
  display: flex;
  align-items: flex-end;
  gap: clamp(1px, .45cqi, 5px);
  border-bottom: 1px solid var(--wc-line);
  background: repeating-linear-gradient(to top, transparent 0 calc(25% - 1px), rgb(150 195 240 / .16) calc(25% - 1px) 25%);
}

.bar-slot { height: 100%; flex: 1; display: flex; align-items: flex-end; min-width: 0; }
.bar { width: 100%; background: linear-gradient(0deg, #4a87a4, #8cdbdc); border-radius: 3px 3px 0 0; min-height: 1px; }
.bar-slot:hover .bar { background: #c9edff; }

.chart-labels {
  display: flex;
  justify-content: space-between;
  gap: 6px 14px;
  flex-wrap: wrap;
  font-size: var(--wc-font-xs);
  color: var(--wc-ink-2);
  margin-top: 8px;
}

.footnote, .balance-unavailable {
  color: var(--wc-ink-2);
  font-size: var(--wc-font-sm);
  line-height: 1.65;
  margin: 13px 0 0;
}

.wallet-line { display: grid; gap: 7px; padding: 13px 0; border-bottom: 1px solid var(--wc-line); }
.wallet-line:first-of-type { padding-top: 0; }
.wallet-line strong { font-size: clamp(21px, 2.6cqi, 28px); }
.updated { display: block; margin-top: 12px; }
.balance-unavailable { min-height: 56px; }
.wallet { display: flex; flex-direction: column; }
.wallet .updated { margin-top: auto; padding-top: 14px; }

.notice {
  justify-self: stretch;
  padding: 11px 14px;
  margin: 0;
  background: color-mix(in srgb, var(--wc-bg) 78%, var(--wc-accent));
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-sm);
  line-height: 1.55;
}

.warning { color: #ffd4a4; }
.warning a { color: inherit; text-underline-offset: 3px; margin-left: 8px; }

.table-wrap { overflow: auto; }
table {
  min-width: max-content;
  width: 100%;
  border-collapse: collapse;
  font-size: var(--wc-font-sm);
  text-align: left;
}

th { font-weight: 500; color: var(--wc-ink-2); padding: 0 12px 10px; white-space: nowrap; }
td { padding: 12px; border-top: 1px solid var(--wc-line); font-variant-numeric: tabular-nums; }
:is(th, td):first-child { padding-left: 0; }
:is(th, td):last-child { padding-right: 0; }
td small { display: block; color: var(--wc-ink-2); font-size: var(--wc-font-xs); margin-top: 4px; }
.empty { color: var(--wc-ink-2); font-size: var(--wc-font-md); line-height: 1.65; padding: 22px 4px; margin: 0; text-align: center; }

.donut-wrap { display: flex; align-items: center; gap: clamp(14px, 4cqi, 44px); flex-wrap: wrap; }
.donut { width: clamp(134px, 19cqi, 180px); height: auto; flex: 0 0 auto; }
.donut-num { fill: var(--wc-ink); font-size: 13px; font-variant-numeric: tabular-nums; }
.donut-cap { fill: var(--wc-ink-2); font-size: 8px; letter-spacing: 1px; }
.legend { display: grid; gap: 11px; list-style: none; margin: 0; padding: 0; flex: 1 1 225px; }
.legend li { display: grid; grid-template-columns: 9px minmax(0, 1fr) auto auto; align-items: center; gap: 8px; color: var(--wc-ink-2); font-size: var(--wc-font-sm); }
.legend i { width: 9px; height: 9px; border-radius: 3px; }
.legend b { font-variant-numeric: tabular-nums; color: var(--wc-ink); }
.legend small { font-variant-numeric: tabular-nums; min-width: 62px; text-align: right; }

@container (max-width: 880px) {
  .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .metric:nth-child(odd) { border-inline-start: 0; }
  .metric:nth-child(n+3) { border-block-start: 1px solid var(--wc-line); }
}

@container (max-width: 645px) {
  .main-grid { grid-template-columns: minmax(0, 1fr); }
}

@container (max-width: 385px) {
  .metrics { grid-template-columns: minmax(0, 1fr); }
  .metric + .metric { border-inline-start: 0; border-block-start: 1px solid var(--wc-line); }
  .donut-wrap { justify-content: center; }
  .legend small { min-width: auto; }
}

@media (prefers-reduced-motion: reduce) {
  .dashboard * { scroll-behavior: auto; }
}
</style>
