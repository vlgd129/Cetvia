<script setup lang="ts">
import { computed, ref } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import AppCard from '@/components/AppCard.vue'
import { cetvia, type CetviaExternalReceipt, type CetviaExternalSettings } from '@/cetvia'

const props = defineProps<{ available: boolean; senderId: string }>()
const settings = ref<CetviaExternalSettings | null>(null)
const expectedSelf = ref('')
const privateDraft = ref('')
const groupDraft = ref('')
const kind = ref<'private' | 'group'>('private')
const targetId = ref('')
const text = ref('')
const image = ref<{ id: string; name: string; bytes: number } | null>(null)
const busy = ref(false)
const notice = ref('')
const receipt = ref<CetviaExternalReceipt | null>(null)
const targets = computed(() => kind.value === 'private' ? settings.value?.privateTargets ?? [] : settings.value?.groupTargets ?? [])
const errorText: Record<string, string> = {
  CETVIA_EXTERNAL_NOT_CONFIGURED: '请先保存发送账号和接收目标，并连接已有桥接。',
  CETVIA_EXTERNAL_MEDIA_UNSUPPORTED: '外部桥接尚未提供可核对的图文回执，请先完成桥接更新。此次没有发送。',
  CETVIA_EXTERNAL_BRIDGE_UNAVAILABLE: '桥接未运行或响应超时，请启动现有桥接，再刷新连接状态。',
  CETVIA_EXTERNAL_AUTH_FAILED: '控制台令牌无效，请重新连接本机桥接。',
  CETVIA_EXTERNAL_AUTH_OR_SCOPE: '控制台授权已失效或目标未获授权，请核对桥接连接与白名单。',
  CETVIA_EXTERNAL_ACCOUNT_UNVERIFIED: '发送账号与预期不一致，或桥接尚未确认 QQ 登录。此次没有发送。',
  CETVIA_EXTERNAL_TARGET_NOT_ALLOWED: '该接收目标未获授权，请检查发送设置和桥接白名单。',
  CETVIA_EXTERNAL_BRIDGE_REJECTED: '桥接拒绝了本次发送，请检查权限、发送闸门和频率限制。',
  CETVIA_MEDIA_TOO_LARGE: '图片超过 10 MiB，请选择较小的原图。',
  CETVIA_MEDIA_INVALID: '图片无法读取或格式不受支持，请选择有效的 PNG、JPEG、GIF 或 WebP。',
  CETVIA_EXTERNAL_IMAGE_CAPTION_REQUIRED: '当前桥接要求图片附一段说明。此次没有发出，请填写随图文字后重新选择图片。',
  CETVIA_EXTERNAL_OUTBOX_INVALID: '无法在本应用 local 目录准备图片，请检查目录权限。此次没有发送。',
  CETVIA_EXTERNAL_MODE_REQUIRED: '请使用现有桥接模式。',
  CETVIA_EXTERNAL_MEDIA_REQUIRED: '请重新选择一张图片。',
  CETVIA_EXTERNAL_CONFIG_INVALID: '请填写有效的发送账号和接收 QQ 或群号。',
  CETVIA_EXTERNAL_CANCELLED: '已取消选择。',
  CETVIA_EXTERNAL_UNAVAILABLE: '无法读取外部桥接配置，请检查文件权限和桥接地址。',
}
function explain(code?: string) { return errorText[code ?? ''] ?? '操作未完成，请检查桥接登录、会话令牌与目标权限。' }
function ids(value: string) { return [...new Set(value.split(/[\s,，]+/).filter(Boolean))] }
async function load() {
  const value = await cetvia?.qqExternalSettings()
  if (!value) return
  settings.value = value
  expectedSelf.value = value.expectedSelf || props.senderId
  privateDraft.value = value.privateTargets.join('\n')
  groupDraft.value = value.groupTargets.join('\n')
  if (!targetId.value) targetId.value = value.privateTargets[0] ?? ''
  activation.markFresh()
}
async function save() {
  if (busy.value) return
  busy.value = true
  try {
    const result = await cetvia?.qqExternalConfigure({ expectedSelf: expectedSelf.value.trim(),
      privateTargets: ids(privateDraft.value), groupTargets: ids(groupDraft.value) })
    notice.value = result?.ok ? '发送设置已保存。' : explain(result?.error)
    if (result?.ok) await load()
  } catch { notice.value = explain() } finally { busy.value = false }
}
async function pick() {
  if (busy.value) return
  busy.value = true
  try {
    const result = await cetvia?.qqExternalPickImage()
    if (!result?.ok) { notice.value = explain(result?.error); return }
    image.value = result.result as { id: string; name: string; bytes: number }; receipt.value = null; notice.value = '';
  } catch { notice.value = explain() } finally { busy.value = false }
}
async function send() {
  if (busy.value || !image.value || !targets.value.includes(targetId.value)) return
  busy.value = true
  receipt.value = null
  notice.value = ''
  const selected = image.value
  // Consume the selection before submission. A lost acknowledgement must never trigger a resend.
  image.value = null
  try {
    const result = await cetvia?.qqExternalSend({ kind: kind.value, targetId: targetId.value,
      text: text.value, imageId: selected.id, requestId: crypto.randomUUID() })
    receipt.value = result ?? { status: 'unknown', serverConfirmed: false }
    if (result?.status === 'rejected') notice.value = explain(result.code)
  } catch { receipt.value = { status: 'unknown', serverConfirmed: false } }
  finally { busy.value = false }
}
const activation = usePanelActivation(() => load().catch(() => { notice.value = explain('CETVIA_EXTERNAL_UNAVAILABLE') }), {
  canRefresh: () => !settings.value || (
    expectedSelf.value === (settings.value.expectedSelf || props.senderId) &&
    privateDraft.value === settings.value.privateTargets.join('\n') && groupDraft.value === settings.value.groupTargets.join('\n')
  ),
})
</script>

<template>
  <AppCard title="通过现有桥接发送图文">
    <p class="muted">每次只发一条，包含所选图片和可选文字。发送后按消息编号查询服务端，不会自动重发。</p>
    <details class="external-settings" :open="!settings?.expectedSelf">
      <summary>发送账号与授权目标</summary>
      <form @submit.prevent="save">
        <label>发送账号 QQ<input v-model="expectedSelf" inputmode="numeric" maxlength="16" :disabled="busy"></label>
        <label>允许的私聊 QQ<textarea v-model="privateDraft" rows="2" maxlength="900" :disabled="busy"></textarea></label>
        <label>允许的群号（可留空）<textarea v-model="groupDraft" rows="2" maxlength="900" :disabled="busy"></textarea></label>
        <div class="actions"><button :disabled="busy" type="submit">保存发送设置</button>
          <span class="muted">使用已连接桥接的控制台授权。</span></div>
      </form>
    </details>
    <form @submit.prevent="send">
      <div class="actions">
        <label>接收类型<select v-model="kind" :disabled="busy" @change="targetId = ''"><option value="private">私聊</option><option value="group">群聊</option></select></label>
        <label>接收目标<select v-model="targetId" :disabled="busy"><option value="" disabled>选择已授权目标</option><option v-for="id in targets" :key="id" :value="id">{{ id }}</option></select></label>
      </div>
      <label>随图文字（可留空）<textarea v-model="text" rows="2" maxlength="500" :disabled="busy" placeholder="图片和文字放在同一条消息中"></textarea></label>
      <div class="actions"><button type="button" :disabled="busy" @click="pick()">选择图片（≤10 MiB）</button>
        <span v-if="image">{{ image.name }} · {{ (image.bytes / 1024).toFixed(1) }} KiB</span>
        <button type="submit" :disabled="busy || !available || !image || !targets.includes(targetId) || !settings?.expectedSelf">{{ busy ? '正在处理…' : '发送一条图文' }}</button></div>
    </form>
    <p v-if="notice" role="status">{{ notice }}</p>
    <div v-if="receipt" class="receipt" role="status">
      <strong>{{ receipt.serverConfirmed ? '服务端已确认' : receipt.status === 'rejected' ? '未发送' : '结果待确认，请勿重发' }}</strong>
      <p>消息 ID：{{ receipt.messageId || '未取得' }} · serverConfirmed={{ receipt.serverConfirmed }}</p>
      <p v-if="receipt.status === 'unknown'">请求可能已被接收。先在 QQ 核对，不要再次选择同一图片发送。</p>
    </div>
  </AppCard>
</template>

<style scoped>
form { display: grid; gap: 10px; margin-top: 12px; }
label { display: grid; gap: 5px; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
input, select, textarea, button { font: inherit; color: var(--wc-ink); background: rgba(8,34,62,.65); border: 1px solid var(--wc-line); border-radius: 8px; padding: 8px 10px; }
button { cursor: pointer; } button:disabled { opacity: .5; cursor: default; }
textarea { resize: vertical; } .muted { color: var(--wc-ink-2); line-height: 1.6; }
.external-settings { margin-top: 12px; } summary { cursor: pointer; }
.receipt { margin-top: 12px; padding: 12px; background: rgba(8,34,62,.4); border-radius: 10px; }
</style>
