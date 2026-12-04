<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppCard from '@/components/AppCard.vue'
import { cetvia, type CetviaQqSettings, type CetviaToolResult } from '@/cetvia'

const props = defineProps<{ available: boolean; settings: CetviaQqSettings }>()
type Kind = 'private' | 'group'
type Asset = { id: string; name: string; note?: string; kind: 'image' | 'sticker' }
type Result = Record<string, unknown>

const busy = ref(false)
const status = ref('')
const warning = ref(false)
const stickers = ref<Asset[]>([])
const stickerLoaded = ref(false)
const stickerNote = ref('')
const destinationKind = ref<Kind>('private')
const destination = ref('')
const text = ref('')
const media = ref<Asset | null>(null)
const pendingDelete = ref<Asset | null>(null)
const collectionKind = ref<Kind>('private')
const collectionId = ref('')
const messageId = ref('')
const collectionName = ref('')
const receipt = ref<{ id: string; result: string } | null>(null)
const unknown = ref(false)
const idPattern = /^[1-9]\d{0,15}$/
const messagePattern = /^-?[1-9]\d{0,31}$/
const errorLabels: Record<string, string> = {
  CETVIA_QQ_TOOLS_DISABLED: 'QQ 工具暂未就绪。请检查设置和桥接状态。',
  CETVIA_QQ_SCOPE_DENIED: '该账号或群聊未获授权，请检查白名单。',
  CETVIA_QQ_TARGET_FORBIDDEN: '该账号或群聊未获授权，请检查白名单。',
  CETVIA_QQ_WRITE_GATE_CLOSED: '发送开关已关闭。',
  CETVIA_MEDIA_TOO_LARGE: '图片最多 10 MB，表情最多 1 MB。',
  CETVIA_MEDIA_INVALID: '文件不是可用的图片或表情。',
  CETVIA_MEDIA_NOT_FOUND: '找不到这件本机素材，请刷新表情库。',
  CETVIA_QQ_MEDIA_UNAVAILABLE: '这条消息没有可用于收藏的图片。',
  CETVIA_TOOL_AUTH_REQUIRED: '内置桥接暂未完成访问设置。',
}

function record(value: unknown): Result | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Result : null
}

function asset(value: unknown, kind: Asset['kind']): Asset | null {
  const row = record(value)
  return row?.kind === kind && typeof row.id === 'string' && /^[0-9a-f-]{36}$/.test(row.id) && typeof row.name === 'string'
    ? { id: row.id, name: row.name.slice(0, 160), kind, note: typeof row.note === 'string' ? row.note.slice(0, 128) : undefined }
    : null
}

function report(text: string, caution = false) {
  status.value = text
  warning.value = caution
}

function isId(value: string) {
  return idPattern.test(value) && Number.isSafeInteger(Number(value))
}

function permitted(kind: Kind, target: string) {
  if (!isId(target)) return false
  return kind === 'private' ? [props.settings.ownerQQ, ...props.settings.whitelist].includes(target)
    : (props.settings.groupTargets ?? []).includes(target)
}

const qqReady = computed(() => props.available && props.settings.toolsEnabled === true)
const canSend = computed(() => qqReady.value && props.settings.sendingEnabled === true && !busy.value && !unknown.value
  && permitted(destinationKind.value, destination.value.trim()) && text.value.length <= 2000
  && Boolean(text.value.trim() || media.value))
const canCollect = computed(() => qqReady.value && !busy.value && permitted(collectionKind.value, collectionId.value.trim())
  && messagePattern.test(messageId.value.trim()))

async function run(action: () => Promise<CetviaToolResult | undefined>, use: (value: unknown) => void, sending = false) {
  if (busy.value || !props.available) return
  busy.value = true
  report('')
  try {
    const result = await action()
    if (result?.ok) use(result.result)
    else if (result?.error !== 'CETVIA_MEDIA_SELECTION_CANCELLED') {
      const reason = result?.error ?? ''
      if (sending && !Object.hasOwn(errorLabels, reason)) {
        unknown.value = true
        report('暂时无法确认发送结果，请先到 QQ 核对。', true)
      } else {
        report(Object.hasOwn(errorLabels, reason) ? errorLabels[reason] : '操作未完成，请检查桥接状态。', true)
      }
    }
  } catch {
    if (sending) {
      unknown.value = true
      report('暂时无法确认发送结果，请先到 QQ 核对。', true)
    } else report('操作未完成，请检查桥接状态。', true)
  } finally {
    busy.value = false
  }
}

function loadStickers() {
  void run(() => cetvia?.qqTool('listStickers', {}) ?? Promise.resolve(undefined), value => {
    stickers.value = Array.isArray(value) ? value.flatMap(row => {
      const parsed = asset(row, 'sticker')
      return parsed ? [parsed] : []
    }) : []
    stickerLoaded.value = true
  })
}

function pick(kind: Asset['kind']) {
  if (typeof cetvia?.qqPickMedia !== 'function') return
  void run(() => cetvia?.qqPickMedia(kind, kind === 'sticker' ? stickerNote.value.trim() || undefined : undefined)
    ?? Promise.resolve(undefined), value => {
    const result = asset(value, kind)
    if (!result) { report('无法读取选中的素材。', true); return }
    if (kind === 'image') media.value = result
    else {
      stickers.value = [result, ...stickers.value.filter(item => item.id !== result.id)]
      stickerNote.value = ''
    }
    report(kind === 'image' ? '图片已添加到消息。' : '表情已收藏。')
  })
}

function removeSticker() {
  const selected = pendingDelete.value
  if (!selected) return
  void run(() => cetvia?.qqTool('deleteSticker', { id: selected.id }) ?? Promise.resolve(undefined), value => {
    if (value !== true) { report('没有删除表情。', true); return }
    stickers.value = stickers.value.filter(item => item.id !== selected.id)
    if (media.value?.id === selected.id) media.value = null
    pendingDelete.value = null
    report('表情已删除。')
  })
}

function collect() {
  if (!canCollect.value) return
  const name = collectionName.value.trim()
  const args = { requestId: crypto.randomUUID(), kind: collectionKind.value, id: collectionId.value.trim(),
    messageId: messageId.value.trim(), ...(name ? { name } : {}) }
  void run(() => cetvia?.qqTool('collectSticker', args) ?? Promise.resolve(undefined), value => {
    const result = asset(value, 'sticker')
    if (!result) { report('暂时无法确认收藏结果。', true); return }
    stickers.value = [result, ...stickers.value.filter(item => item.id !== result.id)]
    messageId.value = ''
    report('消息中的第一张图片已收藏。')
  })
}

function importVoices() {
  void run(() => cetvia?.qqTool('importLocalVoices', {}) ?? Promise.resolve(undefined), value => {
    const result = record(value)
    const count = Array.isArray(result?.imported) ? result.imported.length : 0
    const skipped = typeof result?.skipped === 'number' ? result.skipped : 0
    report('已导入 ' + count + ' 条语音，跳过 ' + skipped + ' 条。')
  })
}

function send() {
  if (!canSend.value) return
  const target = destination.value.trim()
  const group = destinationKind.value === 'group'
  const body = text.value.trim()
  const segments = [
    ...(body ? [{ type: 'text', text: body }] : []),
    ...(media.value ? [{ type: media.value.kind, id: media.value.id }] : []),
  ]
  receipt.value = null
  void run(() => cetvia?.qqTool(group ? 'sendGroup' : 'sendPrivate', {
    requestId: crypto.randomUUID(), ...(group ? { groupId: target } : { userId: target }), segments,
  }) ?? Promise.resolve(undefined), value => {
    const result = record(value)
    if (result?.status === 'confirmed') {
      const id = typeof result.messageId === 'string' && messagePattern.test(result.messageId) ? result.messageId : '未返回'
      receipt.value = { id, result: result.serverConfirmed === true ? '已回读验证' :
        result.serverConfirmed === false ? '暂未回读验证' : 'QQ 已接收' }
      text.value = ''
      media.value = null
    } else if (result?.status === 'rejected') {
      const reason = typeof result.code === 'string' && Object.hasOwn(errorLabels, result.code) ? errorLabels[result.code] : 'QQ 未接收这条消息。'
      report(reason, true)
    } else {
      unknown.value = true
      report('暂时无法确认发送结果，请先到 QQ 核对。', true)
    }
  }, true)
}

watch(destinationKind, () => { destination.value = '' })
</script>

<template>
  <AppCard title="QQ 工具与本机素材">
    <p v-if="!available" class="muted">启动内置桥接后，可以管理本机表情和语音。</p>
    <template v-else>
      <p v-if="!settings.toolsEnabled" class="muted">启用 QQ 工具后，可以收藏 QQ 消息中的表情和发送消息。</p>
      <p v-else-if="!settings.sendingEnabled" class="muted">发送开关已关闭。可以管理素材。</p>
      <p v-if="status" class="message" :class="{ warning }" role="status">{{ status }}</p>

      <details class="extra">
        <summary>表情和语音</summary>
        <div class="tools-content">
          <div class="controls">
            <button type="button" class="button" :disabled="busy" @click="loadStickers">读取表情库</button>
            <input v-model="stickerNote" maxlength="80" placeholder="表情备注（可选）" aria-label="表情备注">
            <button v-if="cetvia?.qqPickMedia" type="button" class="button" :disabled="busy" @click="pick('sticker')">导入表情</button>
            <button type="button" class="button" :disabled="busy" title="从安装目录 local/voices 导入" @click="importVoices">导入本机语音</button>
          </div>
          <p v-if="stickerLoaded && !stickers.length" class="muted">本机还没有表情。</p>
          <ul v-if="stickers.length" class="sticker-list">
            <li v-for="item in stickers" :key="item.id" class="controls">
              <span class="sticker-label">{{ item.note || item.name }}</span>
              <button type="button" class="button" :disabled="busy" @click="media = item">加入消息</button>
              <button type="button" class="button" :disabled="busy" @click="pendingDelete = item">删除</button>
            </li>
          </ul>
          <div v-if="pendingDelete" class="controls">
            <span>删除本机表情「{{ pendingDelete.note || pendingDelete.name }}」？</span>
            <button type="button" class="button" :disabled="busy" @click="removeSticker">确认删除</button>
            <button type="button" class="button" :disabled="busy" @click="pendingDelete = null">取消</button>
          </div>

          <form v-if="settings.toolsEnabled" class="tools-content" @submit.prevent="collect">
            <div class="controls">
              <label>来源 <select v-model="collectionKind"><option value="private">私聊</option><option value="group">群聊</option></select></label>
              <label>{{ collectionKind === 'private' ? '来源 QQ 号' : '来源群号' }} <input v-model.trim="collectionId" maxlength="16" inputmode="numeric"></label>
              <label>QQ 消息编号 <input v-model.trim="messageId" maxlength="33"></label>
              <label>表情名称（可选） <input v-model="collectionName" maxlength="80"></label>
              <button type="submit" class="button" :disabled="!canCollect">收藏消息中的第一张图</button>
            </div>
          </form>
        </div>
      </details>

      <details class="extra">
        <summary>发送 QQ 消息</summary>
        <form class="tools-content" @submit.prevent="send">
          <div class="controls">
            <label>发给 <select v-model="destinationKind" :disabled="busy"><option value="private">个人</option><option value="group">群聊</option></select></label>
            <label>{{ destinationKind === 'private' ? 'QQ 号' : '群号' }} <input v-model.trim="destination" maxlength="16" inputmode="numeric" :disabled="busy"></label>
          </div>
          <p v-if="destination && !permitted(destinationKind, destination)" class="muted">请选择已获授权的 QQ 号或群号。</p>
          <label class="text-label">消息文字（可选） <textarea v-model="text" maxlength="2000" rows="3" :disabled="busy"></textarea></label>
          <div class="controls">
            <button v-if="cetvia?.qqPickMedia" type="button" class="button" :disabled="busy" @click="pick('image')">选择本机图片</button>
            <label v-if="stickers.length">选择表情 <select :value="media?.kind === 'sticker' ? media.id : ''" :disabled="busy"
              @change="media = stickers.find(item => item.id === ($event.target as HTMLSelectElement).value) ?? null">
              <option value="">请选择</option>
              <option v-for="item in stickers" :key="item.id" :value="item.id">{{ item.note || item.name }}</option>
            </select></label>
            <span v-if="media">{{ media.note || media.name }}</span>
            <button v-if="media" type="button" class="button" :disabled="busy" @click="media = null">移除附件</button>
            <button type="submit" class="button primary" :disabled="!canSend">发送到 QQ</button>
          </div>
          <p v-if="receipt" class="message" role="status">消息编号 {{ receipt.id }} · {{ receipt.result }}</p>
          <button v-if="unknown" type="button" class="button" :disabled="busy" @click="unknown = false">已在 QQ 核对，继续</button>
        </form>
      </details>
    </template>
  </AppCard>
</template>

<style scoped>
.extra { margin: 10px 0; color: var(--wc-ink); }
.extra summary { cursor: pointer; font-size: var(--wc-font-md); }
.tools-content { display: grid; gap: 8px; padding: 8px 0 4px; }
.controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.muted { margin: 7px 0; color: var(--wc-ink-2); font-size: var(--wc-font-sm); }
.message { margin: 8px 0; font-size: var(--wc-font-md); overflow-wrap: anywhere; }
.warning { color: var(--wc-warn); }
.text-label { display: grid; gap: 5px; }
.sticker-list { margin: 0; padding: 0; list-style: none; max-height: 240px; overflow-y: auto; }
.sticker-list li { padding: 5px 0; border-bottom: 1px solid var(--wc-line); }
.sticker-label { flex: 1; min-width: 75px; overflow-wrap: anywhere; }
.button, input, select, textarea {
  min-height: 34px; padding: 5px 10px; border: 1px solid rgba(160, 200, 245, .38);
  border-radius: var(--wc-radius-sm); background: #142c46; color: var(--wc-ink); font: inherit; font-size: var(--wc-font-sm);
}
input, select { max-width: 100%; }
.button { cursor: pointer; }
.button.primary { background: #28578e; border-color: #86abd7; }
.button:hover:enabled { background: var(--wc-warm); }
.button:disabled { opacity: .58; cursor: default; }
:focus-visible { outline: 2px solid #aed3ff; outline-offset: 2px; }
</style>
