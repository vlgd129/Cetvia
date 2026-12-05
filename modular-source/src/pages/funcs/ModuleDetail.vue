<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'
import ToolPurposeList from './ToolPurposeList.vue'
import AbilityTryButton from './AbilityTryButton.vue'
import { actionPayload, configPayload, failure, frameDocument, localStarMapPage, localToolPurposes, modelEligible, permissions, sources, statuses, tool,
  type Action, type Detail, type FieldValue, type ModuleCard } from './registryModel'

const props = defineProps<{ card: ModuleCard; manage?: boolean }>()
const emit = defineEmits<{ changed: [message?: string] }>()
const detail = ref<Detail>()
const draft = ref<Record<string, FieldValue>>({})
const argsDraft = ref<Record<string, string | boolean>>({})
const actionName = ref('')
const current = computed(() => detail.value?.module || props.card)
const action = computed(() => current.value.actions.find(item => item.name === actionName.value))
const compatible = computed(() => current.value.apiVersion === 1)
const enabled = computed(() => current.value.enabled !== false && current.value.status !== 'disabled')
const canInvoke = computed(() => compatible.value && enabled.value && current.value.authorized && !['missing_deps','unconfigured'].includes(current.value.status))
const invocationHint = computed(() => {
  if (current.value.source !== 'user' || !current.value.actions.length || !enabled.value) return ''
  if (!modelEligible(current.value)) return '此插件的动作可由你在功能页调用。'
  if (!current.value.authorized) return '授权并完成必填设置后，伙伴即可调用。'
  if (!canInvoke.value) return '完成插件配置后，伙伴即可调用。'
  return '伙伴可在聊天中调用此插件。'
})
const uninstallPrompt = ref(false)
const purgeConfig = ref(false)
const pendingFrame = shallowRef<{ source: Window; id: string; action: Action; args: Record<string, unknown>; display: string }>()
const frame = ref<HTMLIFrameElement>()
const doc = ref('')
const localPage = ref('')
const logs = ref<string | null>(null)
const notice = ref('')
const error = ref('')
const busy = ref(false)
const loading = ref(false)
const result = ref('')
let active = true
let sequence = 0
const view = crypto.randomUUID()

function handle() { return { id: props.card.id, fingerprint: props.card.fingerprint, view } }
function renderResult(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '完成'
}
async function load() {
  const run = ++sequence
  loading.value = true
  error.value = ''
  doc.value = ''
  localPage.value = ''
  pendingFrame.value = undefined
  try {
    const data = await tool<Detail>('detail', handle())
    if (!active || run !== sequence) return
    if (data.module.fingerprint !== props.card.fingerprint) {
      emit('changed')
      throw Error('模块已发生变化，正在读取最新版本。')
    }
    detail.value = data
    draft.value = Object.fromEntries(data.module.config.map(field => [
      field.key, field.secret ? '' : data.values[field.key] ?? field.default ?? (field.type === 'boolean' ? false : ''),
    ]))
    if (!data.module.actions.some(item => item.name === actionName.value)) actionName.value = data.module.actions[0]?.name || ''
    if (data.module.ui && canInvoke.value) {
      const page = await tool<unknown>('page', handle())
      if (!active || run !== sequence || !current.value.authorized) return
      if (typeof page === 'string') doc.value = frameDocument(page)
      else {
        const url = localStarMapPage(data.module, page)
        if (!url) throw Error('模块页面地址无效。')
        localPage.value = url
      }
    }
  } catch (e) { if (active && run === sequence) error.value = failure(e) }
  finally { if (run === sequence) loading.value = false }
}
async function access() {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try {
    const operation = current.value.authorized ? 'revoke' : 'grant'
    if (await tool(operation, handle()) === false || !active) return
    await load()
    if (active) { notice.value = operation === 'grant' ? '已授权。' : '已撤销授权。'; emit('changed') }
  } catch (e) { if (active) error.value = failure(e) }
  finally { busy.value = false }
}
async function save() {
  if (busy.value || !detail.value) return
  busy.value = true
  error.value = notice.value = ''
  try {
    const values = configPayload(current.value.config, draft.value, detail.value.secretConfigured)
    await tool('config', { ...handle(), values })
    if (active) { await load(); emit('changed'); notice.value = '设置已保存。' }
  } catch (e) { if (active) error.value = failure(e) }
  finally { busy.value = false }
}
async function changeLifecycle(operation: 'enable' | 'uninstall') {
  if (!props.manage || busy.value || current.value.source === 'external') return
  if (operation === 'uninstall' && current.value.source !== 'user') return
  busy.value = true
  error.value = notice.value = ''
  const data = { id: current.value.id, fingerprint: current.value.fingerprint }
  const nextEnabled = !enabled.value
  const name = current.value.name
  try {
    const success = await (operation === 'enable'
      ? tool(operation, { ...data, enabled: nextEnabled })
      : tool(operation, { ...data, purgeConfig: purgeConfig.value }))
    if (success === false || !active) return
    uninstallPrompt.value = false
    if (operation === 'uninstall') {
      emit('changed', `已卸载「${name}」，可以从插件回收站恢复。`)
    } else {
      await load()
      if (active) emit('changed', `已${nextEnabled ? '启用' : '停用'}「${name}」。`)
    }
  } catch (e) { if (active) error.value = failure(e) }
  finally { busy.value = false }
}
async function getLog() {
  error.value = ''
  try { logs.value = (await tool<string>('log', handle())) || '暂无日志。' }
  catch (e) { error.value = failure(e) }
}
async function invoke(name: string, args: Record<string, unknown>) {
  if (!canInvoke.value || busy.value) throw Error('模块暂时无法执行。')
  busy.value = true
  error.value = notice.value = result.value = ''
  try {
    const data = await tool('invoke', { ...handle(), action: name, args })
    if (active) result.value = renderResult(data)
    return data
  } finally { busy.value = false; if (active) emit('changed') }
}
async function runAction() {
  if (!action.value) return
  try { await invoke(action.value.name, actionPayload(action.value, argsDraft.value)) }
  catch (e) { if (active) error.value = failure(e) }
}
function reply(source: Window, id: string, response: { ok: boolean; data?: unknown; error?: {message: string} }) {
  if (active && frame.value?.contentWindow === source) source.postMessage({ type: 'cetvia:module-result', requestId: id, ...response }, '*')
}
function receive(event: MessageEvent) {
  const data = event.data
  const source = frame.value?.contentWindow
  if (!active || !source || event.source !== source || event.origin !== 'null' || data?.type !== 'cetvia:module-action') return
  if (typeof data.requestId !== 'string' || data.requestId.length > 100) return
  const requested = current.value.actions.find(item => item.name === data.action)
  try {
    if (!requested || !canInvoke.value) throw Error('模块未获准执行该动作。')
    if (busy.value || pendingFrame.value) throw Error('请等待当前操作完成。')
    if (!data.args || typeof data.args !== 'object' || Array.isArray(data.args)) throw Error('动作参数格式无效。')
    const serialized = JSON.stringify(data.args)
    if (!serialized || serialized.length > 65536) throw Error('动作参数过长。')
    pendingFrame.value = { source, id: data.requestId, action: requested, args: JSON.parse(serialized), display: serialized }
  } catch (e) { reply(source, data.requestId, { ok: false, error: { message: failure(e) } }) }
}
async function verifyFrame(approve: boolean) {
  const pending = pendingFrame.value
  if (!pending) return
  pendingFrame.value = undefined
  if (!approve) return reply(pending.source, pending.id, { ok: false, error: { message: '已取消。' } })
  try { reply(pending.source, pending.id, { ok: true, data: await invoke(pending.action.name, pending.args) }) }
  catch (e) { if (active) { error.value = failure(e); reply(pending.source, pending.id, { ok: false, error: { message: error.value } }) } }
}
function dispose() {
  if (!active) return
  active = false
  sequence++
  pendingFrame.value = undefined
  doc.value = ''
  localPage.value = ''
  draft.value = {}
  window.removeEventListener('message', receive)
  void tool('leave', handle()).catch(() => {})
}
onMounted(() => { window.addEventListener('message', receive); void load() })
onBeforeUnmount(dispose)
onDeactivated(dispose)
watch(actionName, () => { argsDraft.value = {} })
watch(() => props.card, card => {
  const changed = detail.value && (card.authorized !== detail.value.module.authorized || card.enabled !== detail.value.module.enabled)
  if (detail.value) detail.value.module = card
  if (changed) void load()
})
</script>

<template>
  <article class="tool-surface module-detail">
    <header class="tool-head">
      <span class="module-icon" aria-hidden="true">{{ current.icon }}</span>
      <h2>{{ current.name }}</h2><small class="source">{{ sources[current.source] }}</small>
      <span class="status" :data-state="current.status">{{ statuses[current.status] }}</span>
    </header>
    <p class="tool-note">{{ current.id }} · {{ current.version }}</p>
    <p v-if="current.description">{{ current.description }}</p>
    <ToolPurposeList :items="localToolPurposes(current)" />
    <p v-if="manage && invocationHint" class="tool-note">{{ invocationHint }}</p>
    <strong v-if="!compatible" class="update">待更新 · 此模块需要 API {{ current.apiVersion }}，当前支持 API 1。</strong>
    <p v-if="current.statusDetail" class="diagnostic" :data-state="current.status">{{ current.statusDetail.slice(0, 300) }}</p>
    <div v-if="current.status === 'error'" class="detail-actions">
      <button type="button" class="tool-button" @click="getLog">打开日志</button>
    </div>
    <div v-if="logs !== null" class="tool-log">
      <button type="button" class="tool-button" @click="logs = null">收起日志</button>
      <pre tabindex="0">{{ logs }}</pre>
    </div>
    <p v-if="loading" class="tool-note" role="status">正在读取模块…</p>
    <p v-if="error" class="tool-error" role="alert">{{ error }} <button type="button" class="tool-button" :disabled="busy || loading" @click="load">重试</button></p>
    <p v-if="notice" class="tool-note" role="status">{{ notice }}</p>
    <AbilityTryButton v-if="detail && canInvoke && modelEligible(current) && action" :ability="{ id: current.id, module: true }"
      :name="current.name" :disabled="busy || loading"
      :prompt="'请用「' + current.name + '」的「' + action.label + '」帮我试一下。' + (Object.keys(action.args).length ? '如果缺少参数，请先问我。' : '告诉我实际运行的结果。')" />
    <template v-if="manage && current.source !== 'external'">
      <div class="detail-actions">
        <button type="button" class="tool-button" :disabled="busy || loading" @click="changeLifecycle('enable')">{{ enabled ? '停用' : '启用' }}</button>
        <button type="button" class="tool-button"
          :title="current.source === 'builtin' ? '随包内置，只能停用' : undefined"
          :disabled="busy || loading || current.source === 'builtin'" @click="uninstallPrompt = true; purgeConfig = false">卸载</button>
      </div>
      <p v-if="!enabled" class="tool-note">调用这个模块时会收到已停用提示。</p>
      <section v-if="uninstallPrompt" class="frame-prompt uninstall-prompt" role="region" aria-label="卸载选项">
        <strong>卸载「{{ current.name }}」</strong>
        <label><input type="checkbox" v-model="purgeConfig">同时删除配置</label>
        <div class="detail-actions">
          <button type="button" class="tool-button danger" :disabled="busy" @click="changeLifecycle('uninstall')">继续卸载</button>
          <button type="button" class="tool-button" :disabled="busy" @click="uninstallPrompt = false">取消</button>
        </div>
      </section>
    </template>
    <section v-if="compatible" class="module-access">
      <div>
        <b>{{ current.authorized ? '已授权' : '尚未授权' }}</b>
        <p class="tool-note">{{ current.permissions.length ? current.permissions.map(key => permissions[key] || key).join('、') : '模块未声明额外权限。' }}</p>
      </div>
      <button type="button" class="tool-button" :disabled="busy || loading || (!current.authorized && current.status === 'missing_deps')" @click="access">{{ current.authorized ? '撤销授权' : '授权' }}</button>
    </section>
    <template v-if="detail && compatible">
      <section v-if="pendingFrame" class="frame-prompt" role="region" aria-label="模块操作确认">
        <strong>{{ current.name }} 请求执行「{{ pendingFrame.action.label }}」</strong>
        <pre tabindex="0">{{ pendingFrame.display }}</pre>
        <button type="button" class="tool-button" @click="verifyFrame(true)">确认执行</button>
        <button type="button" class="tool-button" @click="verifyFrame(false)">取消</button>
      </section>
      <iframe v-if="localPage" name="cetvia-module-page" sandbox="allow-scripts allow-same-origin"
        referrerpolicy="no-referrer" :src="localPage" :title="current.name" />
      <iframe v-else-if="doc" ref="frame" name="cetvia-module-page" sandbox="allow-scripts"
        referrerpolicy="no-referrer" :srcdoc="doc" :title="current.name" />
      <form v-if="current.config.length" class="module-form" @submit.prevent="save">
        <h3>模块设置</h3>
        <label v-for="field in current.config" :key="field.key" :class="{check:field.type === 'boolean'}">
          <span>{{ field.label }} <small v-if="field.required">必填</small></span>
          <input v-if="field.type === 'boolean'" v-model="draft[field.key]" type="checkbox">
          <input v-else v-model="draft[field.key]" :type="field.secret ? 'password' : field.type === 'number' ? 'number' : 'text'" :step="field.type === 'number' ? 'any' : undefined"
            :autocomplete="field.secret ? 'new-password' : 'off'" :placeholder="field.secret && detail.secretConfigured[field.key] ? '已配置，留空继续使用' : ''"
            :required="field.required && !(field.secret && detail.secretConfigured[field.key])">
        </label>
        <button class="tool-button" type="submit" :disabled="busy || loading">保存设置</button>
      </form>
      <form v-if="current.actions.length" class="module-form" @submit.prevent="runAction">
        <h3>调用模块</h3>
        <label>动作<select v-model="actionName"><option v-for="item in current.actions" :key="item.name" :value="item.name">{{ item.label }}</option></select></label>
        <template v-if="action">
          <label v-for="(kind, key) in action.args" :key="key" :class="{check:kind === 'boolean'}">
            <span>{{ key }} <small>{{ kind }}</small></span>
            <input v-if="kind === 'boolean'" v-model="argsDraft[key]" type="checkbox">
            <textarea v-else-if="kind === 'object' || kind === 'array'" :value="String(argsDraft[key] ?? '')" required rows="2" @input="argsDraft[key] = ($event.target as HTMLTextAreaElement).value"></textarea>
            <input v-else v-model="argsDraft[key]" :type="kind === 'integer' || kind === 'number' ? 'number' : 'text'" :step="kind === 'integer' ? 1 : 'any'">
          </label>
          <button type="submit" class="tool-button" :disabled="!canInvoke || busy || loading">{{ busy ? '处理中…' : '执行动作' }}</button>
        </template>
      </form>
      <pre v-if="result" class="action-result" aria-live="polite" tabindex="0">{{ result }}</pre>
    </template>
  </article>
</template>


