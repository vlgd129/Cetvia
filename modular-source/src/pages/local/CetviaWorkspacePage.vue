<script setup lang="ts">
import { computed, ref, toRaw } from 'vue'
import { cetvia, type CetviaWorkspaceSnapshot } from '@/cetvia'
import { usePanelActivation } from '@/api/panelReads'
import CetviaProfileHero from '@/components/CetviaProfileHero.vue'
import ChannelConnectionCard from '@/components/ChannelConnectionCard.vue'
import PartnerBackupCard from '@/components/PartnerBackupCard.vue'
import { qqEnabled } from '@/stores/qqIntegration'

const props = defineProps<{ page: string }>()
const snapshot = ref<CetviaWorkspaceSnapshot>()
const personaTab = ref<'current' | 'local'>('current')
const currentSource = ref<CetviaWorkspaceSnapshot['source']>()
const bridgeCard = ref<CetviaWorkspaceSnapshot>()
const showLocal = computed(() => props.page !== 'persona' || personaTab.value === 'local' || currentSource.value === 'local')
const text = ref('')
const id = ref('')
const privateList = ref('')
const groupList = ref('')
const config = ref<NonNullable<CetviaWorkspaceSnapshot['config']>>({ port: 3100, ownerQQ: '', botQQ: '',
  allow: { private: [], groups: [] }, dshBaseUrl: '', httpOrigin: 'http://127.0.0.1:3000', wsUrl: 'ws://127.0.0.1:3001',
  provider: 'onebot', forwarding: false, toolsEnabled: false, sendingEnabled: false, selfHeal: true })
const baseline = ref('')
const busy = ref(false)
const notice = ref('')
const error = ref('')
const editable = computed(() => (showLocal.value && ['persona', 'memories', 'diary', 'letters', 'accounts', 'params'].includes(props.page)) ||
  (props.page === 'funcs' && qqEnabled.value))
const textPage = computed(() => ['persona', 'memories', 'diary', 'letters'].includes(props.page))
const draft = () => JSON.stringify([text.value, id.value, privateList.value, groupList.value, config.value])
const dirty = computed(() => baseline.value !== '' && baseline.value !== draft())
const descriptions: Record<string, string> = {
  memories: '记录你想长期保存的文字笔记；结构化条目可在「本机记忆」管理。',
  diary: '按日期记录。选择日期后点击打开，编辑并保存到本机。',
  letters: '给自己或伙伴写信。选择已有文件，或填写一个新的文件名。',
  accounts: '只配置本机内置桥接的允许名单。首次不允许任何陌生联系人或群。',
  params: '可视化配置本机桥接。修改后重新启动内置桥接生效。',
  funcs: '本机功能开关。发送和转发默认关闭，完整配置账号后才可开启。',
  snowluma: 'SnowLuma 由你自行安装。连接与注入的详细设置在「QQ 连接」。',
  see: '看屏幕需要本机桥接，连接后可使用屏幕共享与对话。',
  ashu: '这个入口属于已有本机主人的协作系统，新用户可以使用其他本机功能。',
}
const editorTitles: Record<string, string> = { persona: '人格卡', memories: '我的记忆笔记', diary: '日记正文', letters: '信件正文' }
function apply(data: CetviaWorkspaceSnapshot) {
  snapshot.value = data
  text.value = data.text ?? ''
  id.value = data.id ?? ''
  if (data.config) {
    config.value = structuredClone(data.config)
    privateList.value = data.config.allow.private.join('\n')
    groupList.value = data.config.allow.groups.join('\n')
  }
  baseline.value = draft()
}
async function load(force = false) {
  if (props.page === 'funcs' && !qqEnabled.value) return
  const visibleDraft = dirty.value && showLocal.value
  if (!cetvia?.workspaceRead || busy.value || (!force && visibleDraft)) return
  if (force && visibleDraft && !window.confirm('重新读取会替换当前未保存的草稿，继续吗？')) return
  const previous = draft()
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const data = await cetvia.workspaceRead(props.page, props.page === 'persona'
      ? { source: personaTab.value } : { ...(id.value ? { id: id.value } : {}) })
    if (props.page === 'persona' && personaTab.value === 'current') {
      currentSource.value = data.source
      bridgeCard.value = data.ok && data.source === 'external' ? data : undefined
      if (!data.source && data.ok) throw Error('无法确认人格卡的来源，请重新读取。')
    }
    if (!data.ok) throw Error(data.error || '暂时无法读取本机数据。')
    if (data.source === 'external' || data.readOnly) return
    const unchanged = previous === draft()
    if (unchanged && (visibleDraft || !dirty.value)) apply(data)
  } catch (e) {
    if (props.page === 'persona' && personaTab.value === 'current') bridgeCard.value = undefined
    error.value = (e as Error).message || '本机数据暂时不可读取。'
  }
  finally { busy.value = false }
}
const activation = usePanelActivation(() => load(), { canRefresh: () => !dirty.value || !showLocal.value })
async function selectPersona(source: 'current' | 'local') {
  if (busy.value || personaTab.value === source) return
  personaTab.value = source
  error.value = ''; notice.value = ''
  await load()
}
function list(value: string) { return [...new Set(value.split(/[\s,，;；]+/).filter(Boolean))] }
async function save() {
  if (!editable.value || !cetvia?.workspaceSave || busy.value || !snapshot.value?.revision) return
  busy.value = true; error.value = ''; notice.value = ''
  const previous = draft()
  try {
    const outgoing = structuredClone(toRaw(config.value))
    outgoing.allow = { private: list(privateList.value), groups: list(groupList.value) }
    const data = await cetvia.workspaceSave(props.page, { revision: snapshot.value.revision,
      ...(textPage.value ? { text: text.value, ...(id.value ? { id: id.value } : {}) } : { config: outgoing }) })
    if (!data.ok) throw Error(data.error || '保存未完成。')
    const unchanged = previous === draft()
    if (unchanged) apply(data)
    else {
      snapshot.value = data
      baseline.value = previous
    }
    activation.markFresh()
    notice.value = unchanged ? '已保存到本机。' : '刚才提交的内容已保存，你继续输入的内容仍是草稿。'
  } catch (e) { error.value = (e as Error).message || '保存未完成。' }
  finally { busy.value = false }
}
async function service(action: string) {
  if (!cetvia?.workspaceAction || busy.value) return
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const data = await cetvia.workspaceAction(action)
    if (!data.ok) throw Error(data.error || '操作未完成。')
    snapshot.value = data
    notice.value = '操作已完成，请查看下方实际运行状态。'
  } catch (e) { error.value = (e as Error).message }
  finally { busy.value = false }
}
const enabledLabel = (value: boolean | null | undefined) => value === true ? '已连接' : value === false ? '未连接' : '未检测'
const selectId = ref('')
async function openFile() {
  if (busy.value) return
  if (dirty.value && !window.confirm('切换文件会替换未保存的草稿，继续吗？')) return
  baseline.value = ''
  id.value = selectId.value
  await load(true)
}
</script>

<template>
  <section class="workspace" :data-local-page="page">
    <CetviaProfileHero v-if="page === 'status'" />
    <div v-if="page === 'persona' && (currentSource === 'external' || (error && !currentSource) || personaTab === 'local')" class="persona-sources" role="group" aria-label="人格卡来源">
      <button type="button" :disabled="busy" :aria-pressed="personaTab === 'current'" @click="selectPersona('current')">当前桥接</button>
      <button type="button" :disabled="busy" :aria-pressed="personaTab === 'local'" @click="selectPersona('local')">Cetvia 本地</button>
    </div>
    <div v-if="page !== 'persona'" class="mode"><b><i aria-hidden="true"></i>本机模式</b>
      <span v-if="page === 'status' || page === 'maint'">数据保存在此安装目录的 local 中</span>
      <span v-else-if="page !== 'funcs' || qqEnabled">{{ descriptions[page] }}</span>
    </div>
    <ChannelConnectionCard v-if="page === 'maint'" />
    <PartnerBackupCard v-if="page === 'maint'" />
    <div v-if="error" class="notice bad" role="alert">{{ error }}<button type="button" :disabled="busy" @click="load(true)">重新读取</button></div>
    <div v-if="notice" class="notice" role="status">{{ notice }}</div>

    <div v-if="page === 'diary' || page === 'letters'" class="file-bar">
      <label>{{ page === 'diary' ? '日期' : '文件名' }}
        <input v-model="selectId" :type="page === 'diary' ? 'date' : 'text'" :placeholder="page === 'letters' ? '例如：给未来的自己.md' : ''" />
      </label>
      <select v-if="page === 'letters' && snapshot?.entries?.length" v-model="selectId" aria-label="已有信件">
        <option value="">选择已有信件</option><option v-for="name in snapshot.entries" :key="name">{{ name }}</option>
      </select>
      <button type="button" :disabled="busy" @click="openFile">打开 / 新建</button>
      <span>当前：{{ snapshot?.id || '正在读取' }}</span>
    </div>

    <template v-if="page === 'persona' && (!showLocal || !snapshot)">
      <div v-if="!showLocal && bridgeCard" class="card">
        <div class="card-title"><b>{{ bridgeCard.roleName }}</b><span>本机桥接 · 只读</span></div>
        <pre class="persona-content" tabindex="0" aria-label="桥接人格卡正文">{{ bridgeCard.text }}</pre>
      </div>
      <div v-if="!showLocal && bridgeCard" class="actions footer"><button type="button" :disabled="busy" @click="load(true)">重新读取</button></div>
      <p v-else-if="busy" class="muted" role="status">正在读取人格卡…</p>
    </template>
    <div v-else-if="textPage" class="card">
      <div class="card-title"><b>{{ page === 'persona' ? snapshot?.roleName || '人格卡' : editorTitles[page] }}</b><span>{{ page === 'persona' ? 'Cetvia 本地 · ' : '' }}{{ text.length }} 字 · {{ dirty ? '未保存' : '已载入' }}</span></div>
      <textarea v-model="text" class="editor" :aria-label="page + '正文'" spellcheck="false" :placeholder="page === 'memories' ? '这里还没有笔记，写下第一条想记住的事情。' : '写下你的内容…'"></textarea>
    </div>

    <div v-else-if="page === 'accounts'" class="card fields">
      <label>主人 QQ<input v-model="config.ownerQQ" inputmode="numeric" placeholder="尚未设置" /></label>
      <div class="two-col">
        <label>允许的私聊 QQ（每行一个）<textarea v-model="privateList" class="list-editor" placeholder="空白表示没有额外允许的联系人"></textarea></label>
        <label>允许的群号（每行一个）<textarea v-model="groupList" class="list-editor" placeholder="空白表示不开放群聊"></textarea></label>
      </div>
      <p class="muted">保存到 local/cetviabridge/config.json 的 allow.private / allow.groups。</p>
    </div>

    <div v-else-if="page === 'params'" class="card fields">
      <div class="two-col">
        <label>内置桥接端口<input v-model.number="config.port" type="number" min="1024" max="65535" /></label>
        <label>DSH 本机地址<input v-model="config.dshBaseUrl" placeholder="http://127.0.0.1:端口" /></label>
        <template v-if="qqEnabled">
          <label>机器人 QQ<input v-model="config.botQQ" inputmode="numeric" placeholder="尚未设置" /></label>
          <label>OneBot 后端<select v-model="config.provider"><option value="onebot">OneBot</option><option value="snowluma">SnowLuma</option><option value="napcat">NapCat</option><option value="llonebot">LLOneBot</option><option value="lagrange">Lagrange</option></select></label>
          <label>OneBot HTTP<input v-model="config.httpOrigin" /></label>
          <label>OneBot WebSocket<input v-model="config.wsUrl" /></label>
        </template>
      </div>
      <p v-if="qqEnabled" class="muted">访问令牌请在 QQ 连接页配置。</p>
    </div>

    <div v-else-if="page === 'funcs'" class="card">
      <template v-if="qqEnabled">
      <label class="toggle"><input v-model="config.forwarding" type="checkbox" /><span><b>QQ 消息转发</b><small>将允许的 QQ 会话交给你的 DSH。</small></span></label>
      <label class="toggle"><input v-model="config.toolsEnabled" type="checkbox" /><span><b>QQ 工具</b><small>开放内置桥接的工具能力。</small></span></label>
      <label class="toggle"><input v-model="config.sendingEnabled" type="checkbox" /><span><b>发送闸门</b><small>关闭后阻止内置桥接向 QQ 发送消息。</small></span></label>
      <label class="toggle"><input v-model="config.selfHeal" type="checkbox" /><span><b>掉线自愈</b><small>按配置恢复已有连接。</small></span></label>
      </template>
      <router-link class="link" to="/local-memory">记忆系统与记忆开关 →</router-link>
    </div>

    <div v-else-if="page === 'snowluma'" class="card">
      <h2>{{ snapshot?.snowluma?.source && snapshot.snowluma.source !== 'missing' ? '已检测到 SnowLuma' : '尚未安装 SnowLuma' }}</h2>
      <p>SnowLuma 不随安装包分发。请自行下载有权使用的版本，在 QQ 连接页选择安装目录。</p>
      <div class="status-grid"><span>来源</span><b>{{ { bundled: '包内自装目录', external: '外部目录', missing: '未检测到' }[snapshot?.snowluma?.source || 'missing'] }}</b><span>QQ 连接</span><b>{{ enabledLabel(snapshot?.bridge?.qqLoggedIn) }}</b></div>
      <p v-if="snapshot?.snowluma?.directory" class="muted">{{ snapshot.snowluma.directory }}</p>
      <router-link class="primary link" to="/qq">打开 QQ 连接设置</router-link>
      <a v-if="snapshot?.snowluma?.downloadUrl" class="link" :href="snapshot.snowluma.downloadUrl" target="_blank" rel="noreferrer">查看 SnowLuma 安装来源</a>
    </div>

    <template v-else-if="page === 'maint' || page === 'status'">
      <div class="card">
        <h2>本机服务</h2>
        <dl class="service-list">
          <div v-if="qqEnabled"><dt>内置桥接</dt><dd>{{ enabledLabel(snapshot?.bridge?.bridgeHealthy) }}<small v-if="snapshot?.bridge?.bridgeOwned">由 Cetvia 管理</small></dd></div>
          <div><dt>记忆星图</dt><dd>{{ snapshot?.starmap?.running ? '运行中' : '已停止' }}<small>端口 {{ snapshot?.starmap?.port || 3336 }}</small></dd></div>
          <div><dt>聊天服务</dt><dd>{{ snapshot?.chat?.state || snapshot?.chat?.status || '尚未启动' }}</dd></div>
        </dl>
        <p v-if="qqEnabled && snapshot?.bridge?.message" class="muted">{{ snapshot.bridge.message }}</p>
        <div v-if="page === 'maint'" class="actions">
          <template v-if="qqEnabled"><button :disabled="busy" @click="service('bridge-start')">启动内置桥接</button><button :disabled="busy" @click="service('bridge-stop')">停止自有桥接</button></template>
          <button :disabled="busy" @click="service('starmap-start')">启动星图</button><button :disabled="busy" @click="service('starmap-stop')">停止自有星图</button>
        </div>
      </div>
      <div v-if="page === 'maint'" class="card"><h2>本机日志</h2><pre>{{ snapshot?.logs || '尚无日志。启动内置服务后，运行记录会显示在这里。' }}</pre></div>
      <div v-else class="card"><h2>记忆</h2><router-link class="link" to="/local-memory">打开本机记忆</router-link><router-link class="link" to="/starmap">打开记忆星图</router-link></div>
    </template>

    <div v-else class="card unavailable"><div class="empty-icon">{{ page === 'see' ? '◉' : 'C' }}</div><h2>{{ page === 'see' ? '需要本机桥接 / 当前不可用' : '阿枢仅本机主人可用' }}</h2><p>{{ snapshot?.message || descriptions[page] }}</p><router-link class="link" to="/login">连接已有桥接</router-link><router-link v-if="page === 'see' && qqEnabled" class="link" to="/qq">配置 QQ 连接</router-link></div>

    <div v-if="editable && (page !== 'persona' || snapshot)" class="actions footer"><span>{{ dirty ? '有未保存的修改，切页会保留草稿。' : '切换页面会保留内容与滚动位置。' }}</span><button :disabled="busy" @click="load(true)">重新读取</button><button class="primary" :disabled="busy || !snapshot?.revision" @click="save">{{ busy ? '处理中…' : '保存到本机' }}</button></div>
  </section>
</template>

<style scoped>
.workspace { max-width: 1180px; min-width: 0; margin: 0 auto; color: var(--wc-ink); container-type: inline-size; }
.mode, .actions, .file-bar, .card-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.mode { margin-bottom: 16px; color: var(--wc-muted); font-size: 12px; text-shadow: var(--wc-text-shadow); }
.mode b { display: inline-flex; align-items: center; gap: 7px; color: var(--wc-ink); font-weight: 600; }
.mode i { width: 7px; height: 7px; border-radius: 50%; background: var(--wc-action); }
.persona-sources { display: flex; gap: 6px; margin-bottom: 16px; }
.persona-sources button[aria-pressed="true"] { border-color: var(--wc-focus); color: var(--wc-ink); background: var(--wc-panel); }
.card {
  padding: clamp(16px, 2.5cqi, 26px); margin: 0 0 16px; border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg); box-shadow: var(--wc-shadow); background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter); overflow-wrap: anywhere;
}
.card h2, .card-title b { color: var(--wc-ink); font-size: 17px; font-weight: 600; line-height: 1.45; }
.card h2 { margin: 0 0 14px; }
.card-title { justify-content: space-between; margin-bottom: 14px; }
.card-title span, .muted, .footer>span, .file-bar>span { font-size: 12px; color: var(--wc-muted); overflow-wrap: anywhere; }
.editor { display: block; width: 100%; min-height: min(270px, 36vh); height: 49vh; resize: vertical; line-height: 1.85; }
textarea, input, select { min-width: 0; max-width: 100%; font: inherit; padding: 9px 12px; color: var(--wc-ink); background: var(--wc-control); border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm); }
textarea:focus, input:focus, select:focus { border-color: var(--wc-focus); }
input::placeholder, textarea::placeholder { color: var(--wc-muted-2); }
.fields label, .file-bar label { display: grid; gap: 7px; min-width: 0; color: var(--wc-ink-2); font-size: 13px; }
.fields>label { max-width: 450px; margin-bottom: 18px; }
.two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px 22px; }
.list-editor { min-height: 180px; resize: vertical; }
.file-bar { align-items: end; margin: 0 0 16px; }
.file-bar>span { align-self: center; }
button, .link {
  display: inline-flex; justify-content: center; align-items: center; padding: 7px 13px; min-height: 34px;
  border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm);
  color: var(--wc-ink); background: var(--wc-control); font: inherit; font-size: 13px; cursor: pointer; text-decoration: none;
}
button:hover:enabled, .link:hover { border-color: var(--wc-focus); }
button:disabled { opacity: .5; cursor: default; }
.primary { background: var(--wc-action); color: var(--wc-action-ink); font-weight: 600; text-shadow: none; }
.link { margin: 3px 8px 3px 0; }
.footer { justify-content: flex-end; }
.footer>span { margin-right: auto; }
.notice { margin: 0 0 14px; padding: 9px 14px; color: var(--wc-ink); background: var(--wc-panel); border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm); }
.notice.bad { color: var(--wc-alert-ink); background: var(--wc-alert-bg); border-color: var(--wc-alert-line); }
.notice button { margin-left: 12px; }
.status-grid { display: grid; grid-template-columns: auto 1fr; gap: 8px 20px; }
.status-grid span, .service-list dt { color: var(--wc-muted); font-size: 13px; }
.service-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(150px,100%),1fr)); gap: 12px 20px; margin: 0; }
.service-list>div { border-top: 1px solid var(--wc-divider); padding-top: 12px; }
.service-list dd { margin: 4px 0 0; font-size: 17px; font-weight: 550; font-variant-numeric: tabular-nums; }
.service-list small { display: inline-block; margin-left: 9px; font-size: 11px; font-weight: 400; color: var(--wc-muted); }
.service-list ~ .actions { margin-top: 16px; }
.toggle { display: flex; gap: 12px; padding: 13px 0; border-bottom: 1px solid var(--wc-divider); }
.toggle input { width: 17px; accent-color: var(--wc-action); }
.toggle span { display: grid; gap: 3px; }
.toggle small, .unavailable p { color: var(--wc-muted); }
pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.8 Consolas,monospace; color: var(--wc-ink-2); max-height: 320px; overflow: auto; }
.persona-content { max-height: 56vh; font: inherit; line-height: 1.85; user-select: text; }
.unavailable { text-align: center; padding-block: clamp(28px, 6vh, 60px); }
.empty-icon { width: 52px; height: 52px; margin: 0 auto 17px; display: grid; place-items: center; border: 1px solid var(--wc-line); border-radius: 15px; color: var(--wc-action); font-size: 24px; }
:global(:root[data-surface-mode='transparent']) .workspace { text-shadow: var(--wc-text-shadow); }
@container (max-width: 540px) {
  .two-col { grid-template-columns: 1fr; }
  .card-title { align-items: start; }
  .footer>span { flex-basis: 100%; }
}
</style>
