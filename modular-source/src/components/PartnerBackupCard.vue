<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onBeforeUnmount, ref } from 'vue'
import { cetvia, type PartnerBackupAction, type PartnerBackupScope, type PartnerBackupSummary } from '@/cetvia'
import { ocean } from '@/stores/appearance'
import AppCard from './AppCard.vue'

const busy = ref(false), pending = ref(false)
const ticket = ref(''), message = ref(''), error = ref('')
const summary = ref<PartnerBackupSummary>()
const scope = ref<PartnerBackupScope>()
const attachCard = ref(false), hasCopies = ref(false)
const displayed = computed(() => scope.value ?? summary.value)
function closeScope() { scope.value = undefined; attachCard.value = false; error.value = ''; message.value = '' }
let generation = 0
async function run(action: PartnerBackupAction) {
  if (!cetvia?.partnerBackup || busy.value) return
  const current = generation
  busy.value = true
  error.value = ''
  try {
    const card = scope.value?.bridge
    const input = action === 'export' ? { appearance:{ ...ocean }, bridge:attachCard.value && card ? { name:card.name, revision:card.revision } : undefined }
      : action === 'restore' ? ticket.value : undefined
    const result = await cetvia.partnerBackup(action, input)
    if (current !== generation) return
    if (!result.ok) throw new Error(result.error || '操作未完成，请重试。')
    if (action === 'preview') { ticket.value = result.ticket ?? ''; summary.value = result.summary }
    if (result.canceled) return
    if (action === 'scope') { scope.value = result.scope; attachCard.value = false; summary.value = undefined }
    if (result.hasCopies !== undefined) hasCopies.value = result.hasCopies
    if (result.pending !== undefined) pending.value = result.pending
    if (action === 'export') { closeScope(); summary.value = result.summary }
    message.value = result.message || ({export:'已导出伙伴备份。',restore:'备份已就绪，重新启动 Cetvia 后完成恢复。',cancel:'已取消待恢复的备份。'} as Partial<Record<PartnerBackupAction,string>>)[action] || ''
    if (['discard','restore','cancel'].includes(action)) { ticket.value = ''; summary.value = undefined }
  } catch (e) { if (generation === current) error.value = e instanceof Error ? e.message : '无法完成备份操作。' }
  finally { if (generation === current) busy.value = false }
}
function leave() {
  generation++
  if (ticket.value) void cetvia?.partnerBackup?.('discard').catch(() => {})
  busy.value = false
  ticket.value = ''
  summary.value = undefined
  closeScope()
}
onMounted(() => { void run('status') })
onActivated(() => { void run('status') })
onDeactivated(leave)
onBeforeUnmount(leave)
</script>
<template>
  <AppCard v-if="cetvia?.partnerBackup" title="伙伴备份">
    <p>将本机记忆、笔记、人格卡、日记、信件、个人资料、头像以及海洋和玻璃设置存为一个文件。</p>
    <p class="muted">从外接伙伴聊天保存的星辰和对话原文，随该伙伴的桥接资料备份。壁纸素材、Workshop 项目与普通聊天记录需单独迁移。账号和工具授权需在新设备上重新配置。</p>
    <div v-if="!ticket && !pending && !scope" class="actions">
      <button type="button" :disabled="busy" @click="run('scope')">导出伙伴备份</button>
      <button type="button" :disabled="busy" @click="run('preview')">从备份恢复…</button>
      <button v-if="hasCopies" type="button" :disabled="busy" @click="run('openCopies')">打开已恢复的人格卡副本</button>
    </div>
    <section v-if="displayed" aria-label="备份内容">
      <strong>{{ scope ? '本次导出范围' : ticket ? '恢复预览' : '本次导出' }}</strong>
      <time v-if="summary" :datetime="new Date(summary.createdAt).toISOString()">{{ new Date(summary.createdAt).toLocaleString('zh-CN') }}</time>
      <dl>
        <div><dt>本机记忆库</dt><dd>{{ displayed.memories }} 条</dd></div>
        <div><dt>本地人格卡</dt><dd>{{ displayed.roles }} 份</dd></div>
        <div><dt>日记</dt><dd>{{ displayed.diary }} 篇</dd></div>
        <div><dt>信件</dt><dd>{{ displayed.letters }} 封</dd></div>
        <div><dt>笔记</dt><dd>{{ displayed.notes }} 份</dd></div>
        <div><dt>个人资料</dt><dd>{{ displayed.profile ? '包含' : '无' }}</dd></div>
        <div><dt>头像</dt><dd>{{ displayed.avatars }} 张</dd></div>
        <div><dt>外观设置</dt><dd>包含</dd></div>
      </dl>
      <template v-if="scope">
        <p v-if="scope.localRoles.length">已包含本地角色文件「{{ scope.localRoles.join('」、「') }}」。</p>
        <p v-if="scope.legacyPersona || scope.chatPersona" class="muted">{{ [scope.legacyPersona && '旧版本机人格', scope.chatPersona && '独立聊天人格'].filter(Boolean).join('、') }}已包含。</p>
        <div v-if="scope.bridge" class="bridge">
          <template v-if="scope.bridge.name">
            <p>当前桥接人格卡 <strong>{{ scope.bridge.name }}</strong></p>
            <label><input type="checkbox" v-model="attachCard" :disabled="busy" />附带这张人格卡的 Markdown 副本</label>
            <p class="muted">{{ attachCard ? '恢复后可在维护页打开这份副本。' : '如需将这张卡带到新设备，可以勾选附带副本。' }}</p>
          </template>
          <p v-else>{{ scope.bridge.error }} 仍可导出本地资料。</p>
        </div>
        <div class="actions">
          <button type="button" :disabled="busy" @click="run('export')">选择保存位置…</button>
          <button type="button" :disabled="busy" @click="run('scope')">刷新范围</button>
          <button type="button" :disabled="busy" @click="closeScope">取消</button>
        </div>
      </template>
      <p v-else-if="summary?.bridgePersonaName">附带桥接人格卡「{{ summary.bridgePersonaName }}」。恢复后可在维护页打开副本。</p>
      <p v-else class="muted">这份备份未附带桥接人格卡。</p>
      <template v-if="ticket">
        <p>恢复时会合并记忆与文档，同一条记忆或同名文件以备份为准，同时应用备份中的记忆开关和外观。</p>
        <div class="actions"><button type="button" :disabled="busy" @click="run('discard')">取消</button>
          <button type="button" :disabled="busy" @click="run('restore')">确认恢复</button></div>
      </template>
    </section>
    <div v-if="pending" class="actions"><button type="button" :disabled="busy" @click="run('restart')">重启并恢复</button>
      <button type="button" :disabled="busy" @click="run('cancel')">取消待恢复备份</button></div>
    <p v-if="busy" role="status">正在处理…</p>
    <p v-else-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="message" role="status">{{ message }}</p>
  </AppCard>
</template>
<style scoped>
p { margin: 5px 0 11px; line-height: 1.55; font-size: var(--wc-font-sm); }
.muted, dt, time { color: var(--wc-ink-2); }
.bridge { border-left: 2px solid var(--wc-action); padding-left: 12px; margin: 12px 0; }
.bridge label { display:flex; align-items:center; gap:7px; cursor:pointer; }
.bridge input { accent-color:var(--wc-action); }
.bridge .muted { margin-top:6px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
button { min-height: 34px; padding: 6px 12px; color: var(--wc-ink); border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm); background: var(--wc-control); font: inherit; cursor: pointer; }
button:hover:enabled { border-color: var(--wc-action); }
button:disabled { opacity: .55; }
section { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--wc-line); }
time { margin-left: 9px; font-size: var(--wc-font-sm); }
dl { display: grid; grid-template-columns: repeat(auto-fit,minmax(92px,1fr)); gap: 9px; margin: 12px 0; }
dt { font-size: var(--wc-font-sm); }
dd { margin: 2px 0 0; }
.error { color: var(--wc-danger); }
</style>
