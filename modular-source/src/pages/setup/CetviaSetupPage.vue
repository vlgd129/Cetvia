<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { cetvia, type CetviaOnboardingStatus } from '@/cetvia'
import DistributionWizard from './DistributionWizard.vue'
import { markSetupComplete } from '@/stores/onboarding'

const router = useRouter()
type SetupDefaults = { mode: 'bundled-dsh' | 'existing-bridge'; ownerQQ: string; botQQ: string; provider: string; bridgeOrigin: string; bridgeConfig: string }
type SetupState = { ok: boolean; completed: boolean; existingInstallation: boolean; revision: string; defaults: SetupDefaults; message?: string; reason?: string }
type SetupResult = Partial<SetupState> & { ok: boolean; message?: string; reason?: string; error?: string; restartRequired?: boolean }
type SetupApi = {
  onboardingStatus(): Promise<SetupState>
  onboardingSave(input: Record<string, unknown>): Promise<SetupResult>
  onboardingKeepExisting(input: { revision: string }): Promise<SetupResult>
  onboardingProbe(input: { ownerQQ: string; bridgeOrigin: string; bridgeConfig: string }): Promise<{ ok: boolean; message?: string; reason?: string; error?: string }>
  onboardingPickPersona(): Promise<{ ok: boolean; text?: string; name?: string; reason?: string; cancelled?: boolean }>
  onboardingPickBridge(): Promise<{ ok: boolean; path?: string; reason?: string; cancelled?: boolean }>
  desktopShortcut(): Promise<{ ok: boolean; reason?: string }>
}
const api = cetvia as unknown as Partial<SetupApi> | undefined
const loaded = ref<SetupState & Partial<CetviaOnboardingStatus>>()
const useLegacy = ref(false)
const ownerQQ = ref('')
const botQQ = ref('')
const mode = ref<SetupDefaults['mode']>('bundled-dsh')
const provider = ref('napcat')
const bridgeOrigin = ref('http://127.0.0.1:3100')
const bridgeConfig = ref('')
const importPersona = ref(false)
const personaText = ref('')
const personaName = ref('')
const replaceExisting = ref(false)
const step = ref(0)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const finished = ref(false)
const restartRequired = ref(false)
const shortcutDone = ref(false)
const steps = ['认识你的实例', '选择连接方式', '准备人格卡', '开始使用']
const accountValid = (value: string, optional = false) => optional && !value || /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
const ownerValid = computed(() => accountValid(ownerQQ.value) && accountValid(botQQ.value, true) && (!botQQ.value || botQQ.value !== ownerQQ.value))
const existing = computed(() => mode.value === 'existing-bridge')
const canNext = computed(() => !busy.value && (step.value === 0 ? ownerValid.value : step.value === 1 ? !existing.value || !!bridgeConfig.value.trim() : true))

async function load() {
  if (!api?.onboardingStatus || busy.value) return
  busy.value = true; error.value = ''
  try {
    const data = await api.onboardingStatus()
    if (!data?.ok) throw Error(data.reason || '无法读取初始设置，请检查本机数据目录。')
    loaded.value = data
    const d = data.defaults
    mode.value = d.mode; ownerQQ.value = d.ownerQQ; botQQ.value = d.botQQ; provider.value = d.provider
    bridgeOrigin.value = d.bridgeOrigin; bridgeConfig.value = d.bridgeConfig
    notice.value = data.message || ''
  } catch (e) { error.value = e instanceof Error ? e.message : '暂时无法读取初始设置。' }
  finally { busy.value = false }
}
function next() {
  error.value = ''; notice.value = ''
  if (!canNext.value) { error.value = step.value === 0 ? '请输入有效的主人 QQ；机器人 QQ 可留空，但不能与主人相同。' : '请选择已有桥接的 config.json。'; return }
  step.value = Math.min(2, step.value + 1)
}
async function pickBridge() {
  if (!api?.onboardingPickBridge || busy.value) return
  busy.value = true; error.value = ''
  try {
    const result = await api.onboardingPickBridge()
    if (result.ok && result.path) bridgeConfig.value = result.path
    else if (!result.cancelled && result.reason) error.value = result.reason
  } catch { error.value = '无法打开文件选择窗口，请手动填写配置文件路径。' }
  finally { busy.value = false }
}
async function pickPersona() {
  if (!api?.onboardingPickPersona || busy.value) return
  busy.value = true; error.value = ''
  try {
    const result = await api.onboardingPickPersona()
    if (result.ok && typeof result.text === 'string') {
      personaText.value = result.text; personaName.value = result.name || '已选择的文本'; importPersona.value = true
    } else if (!result.cancelled && result.reason) error.value = result.reason
  } catch { error.value = '人格卡没有导入，请选择 UTF-8 的 Markdown 或文本文件。' }
  finally { busy.value = false }
}
async function probe() {
  if (!api?.onboardingProbe || busy.value) return
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const result = await api.onboardingProbe({ ownerQQ: ownerQQ.value.trim(), bridgeOrigin: bridgeOrigin.value.trim(), bridgeConfig: bridgeConfig.value.trim() })
    if (!result.ok) throw Error(result.error || result.reason || '连接未成功，请检查已有桥接。')
    notice.value = result.message || '连接检测通过。'
  } catch (e) { error.value = e instanceof Error ? e.message : '连接未成功，请检查已有桥接。' }
  finally { busy.value = false }
}
async function finish(keep = false) {
  if (!loaded.value || busy.value || !api?.onboardingSave || !api.onboardingKeepExisting) return
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const result = keep ? await api.onboardingKeepExisting({ revision: loaded.value.revision }) : await api.onboardingSave({
      revision: loaded.value.revision, mode: mode.value, ownerQQ: ownerQQ.value.trim(), botQQ: botQQ.value.trim(), provider: provider.value,
      bridgeOrigin: bridgeOrigin.value.trim(), bridgeConfig: bridgeConfig.value.trim(),
      importPersona: !existing.value && importPersona.value, personaText: personaText.value, replaceExisting: replaceExisting.value,
    })
    if (!result.ok) throw Error(result.error || result.reason || result.message || '设置没有保存，请检查填写内容。')
    loaded.value = { ...loaded.value, ...result } as SetupState
    restartRequired.value = result.restartRequired === true
    notice.value = result.message || '设置完成。'
    finished.value = true; step.value = 3
    markSetupComplete()
  } catch (e) { error.value = e instanceof Error ? e.message : '设置没有保存，草稿仍保留。' }
  finally { busy.value = false }
}
async function shortcut() {
  if (!api?.desktopShortcut || busy.value) return
  busy.value = true; error.value = ''
  try {
    const result = await api.desktopShortcut()
    if (!result.ok) throw Error(result.reason || '快捷方式没有创建，可继续从解压目录打开 Cetvia。')
    shortcutDone.value = true
  } catch (e) { error.value = e instanceof Error ? e.message : '快捷方式没有创建。' }
  finally { busy.value = false }
}
async function openChat() { await router.replace('/chat') }
onMounted(load)
</script>

<template>
  <DistributionWizard v-if="loaded?.distributionSetup && !useLegacy" :status="loaded as CetviaOnboardingStatus" @legacy="useLegacy = true" />
  <section v-else class="setup" data-testid="setup-wizard">
    <header class="intro"><div class="wordmark">C</div><div><p class="eyebrow">WELCOME TO CETVIA</p><h1>{{ loaded?.completed && !finished ? '设置你的 Cetvia' : '让你的伙伴，从这里开始' }}</h1><p>选择连接方式，保存自己的资料。你的本机数据都在 local 目录。</p></div></header>
    <ol class="steps" aria-label="设置进度"><li v-for="(label, i) in steps" :key="label" :class="{ current: i === step, done: i < step }"><span>{{ i < step ? '✓' : i + 1 }}</span>{{ label }}</li></ol>
    <div v-if="error" class="message error" role="alert">{{ error }}</div>
    <div v-if="notice" class="message" role="status">{{ notice }}</div>
    <div v-if="!api?.onboardingStatus" class="panel"><h2>请在 Cetvia 桌面应用中完成设置</h2><p>这里需要保存到安装目录的 local 中，浏览器预览不会代替你创建实例。</p></div>
    <template v-else-if="loaded">
      <div v-if="loaded.existingInstallation && !finished" class="existing-note"><div><b>检测到已有实例</b><p>保留原来的连接、人格与资料，直接继续使用。</p></div><button data-testid="setup-keep-existing" type="button" :disabled="busy" @click="finish(true)">保留现有配置</button></div>
      <div v-if="step === 0" class="panel">
        <h2>先认识你</h2><p class="lead">这些信息用于区分主人与机器人。向导不会登录 QQ，也不会发送测试消息。</p>
        <div class="fields two"><label>主人 QQ<span class="required">必填</span><input v-model="ownerQQ" data-testid="setup-owner" inputmode="numeric" maxlength="16" placeholder="填写你自己的 QQ 号" autocomplete="off" /></label><label>机器人 QQ<span class="optional">可选</span><input v-model="botQQ" data-testid="setup-bot" inputmode="numeric" maxlength="16" placeholder="暂时只用桌面聊天，可留空" autocomplete="off" /></label></div>
        <p class="hint">机器人 QQ 与主人 QQ 应不同。发送与转发开关默认关闭，之后可在 QQ 连接页单独配置。</p>
      </div>
      <div v-else-if="step === 1" class="panel">
        <h2>选择你的连接方式</h2>
        <div class="modes">
          <label class="mode-card" :class="{ selected: !existing }"><input v-model="mode" data-testid="setup-mode-bundled" type="radio" value="bundled-dsh" /><b>新建本机实例</b><span>使用内置 DSH，登录你自己的 DeepSeek。人格和记忆从空白开始。</span></label>
          <label class="mode-card" :class="{ selected: existing }"><input v-model="mode" data-testid="setup-mode-existing" type="radio" value="existing-bridge" /><b>连接已有桥接</b><span>沿用这台电脑已运行的 DSH、人格与记忆，不创建另一个身份。</span></label>
        </div>
        <div v-if="existing" class="fields">
          <label>本机桥接地址<input v-model="bridgeOrigin" data-testid="setup-bridge-origin" placeholder="http://127.0.0.1:3100" autocomplete="off" /></label>
          <label>已有桥接配置文件<div class="file-row"><input v-model="bridgeConfig" data-testid="setup-bridge-file" placeholder="选择已有桥接的 config.json" autocomplete="off" /><button data-testid="setup-pick-bridge" type="button" :disabled="busy" @click="pickBridge">选择文件</button></div></label>
          <div class="connection-row"><button data-testid="setup-probe" type="button" :disabled="busy || !bridgeConfig" @click="probe">检测连接</button><span>令牌从已有桥接只读获取，不会显示在界面。</span></div>
        </div>
        <div v-else class="fields"><label>以后使用的 QQ 后端<select v-model="provider" data-testid="setup-provider"><option value="napcat">NapCat</option><option value="llonebot">LLOneBot</option><option value="lagrange">Lagrange</option><option value="snowluma">SnowLuma（自行安装）</option></select></label><p class="hint">仅桌面聊天可以先不连接 QQ。完成向导后，在聊天页打开 DeepSeek 登录入口；QQ 后端安装与令牌在 QQ 连接页配置。</p></div>
      </div>
      <div v-else-if="step === 2" class="panel">
        <h2>{{ existing ? '沿用原来的伙伴' : '准备一份人格卡' }}</h2>
        <template v-if="existing"><p class="lead">已有桥接会继续使用原来的人格、记忆和会话。这里不复制它们，也不导入另一份人格卡。</p><div class="identity-note">同一个伙伴，多一个窗口。Cetvia 只连接你指定的本机桥接。</div></template>
        <template v-else>
          <p class="lead">可以导入你自己准备的 Markdown 或文本，也可以先用空白模板，之后在「人格卡」页编辑。</p>
          <div class="persona-controls"><button data-testid="setup-pick-persona" type="button" :disabled="busy" @click="pickPersona">选择人格卡</button><label><input v-model="importPersona" data-testid="setup-import-persona" type="checkbox" />使用这份人格卡</label><span v-if="personaName">{{ personaName }}</span></div>
          <textarea v-if="importPersona" v-model="personaText" data-testid="setup-persona-text" class="persona-editor" spellcheck="false" placeholder="人格卡正文，最多 256KB"></textarea>
          <div v-else class="identity-note">将创建空白人格模板。不会预置任何人的身份、记忆或语音。</div>
        </template>
        <label v-if="loaded.existingInstallation" class="replace-confirm"><input v-model="replaceExisting" data-testid="setup-replace-existing" type="checkbox" />我选择重新配置本机实例；已导入的人格只有在我明确选择新文件时才会替换。</label>
      </div>
      <div v-else class="panel completed" data-testid="setup-completed"><div class="complete-icon">✓</div><h2>你的 Cetvia 已准备好</h2><p>{{ restartRequired ? '配置已经保存。若原来的聊天服务还在运行，请从托盘退出后重新打开，让新模式生效。' : existing ? '可以进入聊天，继续使用已有的本机伙伴。' : '下一步进入聊天，登录你自己的 DeepSeek。QQ 可以稍后再连接。' }}</p><p class="hint">所有新数据都保存在本软件的 local 目录。升级时请保留这个目录。</p><div class="complete-actions"><button data-testid="setup-shortcut" type="button" :disabled="busy || shortcutDone" @click="shortcut">{{ shortcutDone ? '桌面快捷方式已创建' : '创建 Cetvia 桌面快捷方式' }}</button><button data-testid="setup-open-chat" class="primary" type="button" @click="openChat">进入聊天</button></div></div>
      <footer v-if="!finished" class="navigation"><span>{{ step === 2 && !existing && !importPersona ? '可以稍后再添加人格卡。' : '切换步骤会保留你已填写的内容。' }}</span><button v-if="step > 0" data-testid="setup-back" type="button" :disabled="busy" @click="step--">上一步</button><button v-if="step < 2" data-testid="setup-next" class="primary" type="button" :disabled="!canNext" @click="next">下一步</button><button v-else data-testid="setup-save" class="primary" type="button" :disabled="busy || (loaded.existingInstallation && !replaceExisting) || (!existing && importPersona && !personaText.trim())" @click="finish(false)">{{ busy ? '正在保存…' : '完成设置' }}</button></footer>
    </template>
    <div v-else class="panel loading"><p>{{ busy ? '正在读取本机设置…' : '初始设置尚未就绪。' }}</p><button v-if="!busy" type="button" @click="load">重新读取</button></div>
  </section>
</template>

<style scoped>
.setup { width: min(1040px,100%); margin: 0 auto; color: #e9f4ff; padding: 22px 6px 50px; }.intro { display:flex; align-items:center; gap:22px; margin-bottom:32px; }.wordmark { flex:none; width:70px; height:70px; border-radius:22px; display:grid; place-items:center; background:#0b2945; color:#fff; font:600 34px/1 'Segoe UI',sans-serif; box-shadow:0 10px 30px #06192e33; }.eyebrow { margin:0 0 5px; letter-spacing:2.3px; font-size:10px; color:#a2c8e7; }h1 { margin:0 0 7px; font-size:26px; font-weight:600; }.intro p:last-child { margin:0; color:#bed7eb; font-size:13px; }.steps { padding:0; margin:0 0 25px; list-style:none; display:grid; grid-template-columns:repeat(4,1fr); gap:14px; }.steps li { display:flex; gap:10px; align-items:center; color:#9db9d0; font-size:13px; padding:11px 5px; border-bottom:2px solid #7896b02b; }.steps span { width:24px; height:24px; border-radius:50%; display:grid; place-items:center; background:#183c58; font-size:11px; }.steps .current { color:#edf8ff; border-color:#8cb9df; }.steps .current span,.steps .done span { background:#397298; color:#fff; }.panel { padding:30px 32px; border-radius:20px; border:1px solid #83afd140; background:var(--wc-panel); backdrop-filter:var(--wc-glass-filter); box-shadow:0 14px 45px #04152622; }h2 { margin:0 0 12px; font-size:20px; }.lead { color:#bdd8ed; margin:0 0 25px; font-size:13px; line-height:1.9; }.fields { display:grid; gap:20px; }.fields.two { grid-template-columns:1fr 1fr; }.fields label { display:flex; flex-wrap:wrap; gap:7px; flex-direction:column; color:#d2e7f8; font-size:13px; }.fields label .required,.fields label .optional { display:inline; margin-top:-24px; margin-left:auto; color:#8db4ce; font-size:10px; }input:not([type=checkbox]):not([type=radio]),select,textarea { font:inherit; color:#eaf6ff; border:1px solid #648aaa80; border-radius:10px; background:#082139d9; padding:12px 14px; min-width:0; outline:none; width:100%; }input:focus,select:focus,textarea:focus { border-color:#a4cceb; box-shadow:0 0 0 3px #93c3e51a; }input::placeholder,textarea::placeholder { color:#819eb6; }.hint { color:#9bbdd6; font-size:12px; line-height:1.9; margin:17px 0 0; }.modes { display:grid; grid-template-columns:1fr 1fr; gap:16px; margin:18px 0 26px; }.mode-card { position:relative; display:flex; flex-direction:column; gap:9px; padding:22px 22px 22px 48px; border:1px solid #789ab84d; border-radius:14px; background:#09233b80; cursor:pointer; }.mode-card input { position:absolute; left:20px; top:25px; accent-color:#79bbdf; }.mode-card b { font-size:15px; }.mode-card span { font-size:12px; color:#abc8dd; line-height:1.8; }.mode-card.selected { border-color:#8bc7e5; background:#19456688; box-shadow:0 0 0 2px #92c9e71a; }.file-row { display:flex; gap:10px; }.file-row input { flex:1; }.file-row button { white-space:nowrap; }.connection-row,.persona-controls { display:flex; flex-wrap:wrap; gap:13px; align-items:center; }.connection-row span,.persona-controls>span { color:#a9c6dc; font-size:12px; }.persona-controls label { font-size:12px; color:#cbe3f4; }.persona-controls input,.replace-confirm input { accent-color:#89bfdc; }.persona-editor { min-height:230px; resize:vertical; margin-top:18px; line-height:1.8; }.identity-note { padding:25px; border:1px dashed #7398b477; border-radius:12px; color:#b6d6eb; background:#08233b77; font-size:13px; line-height:1.9; }.replace-confirm { display:flex; align-items:flex-start; gap:8px; font-size:12px; margin-top:22px; color:#f0d3b3; line-height:1.8; }.existing-note { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:16px; margin:0 0 20px; padding:18px 22px; border:1px solid #a5c5d54d; border-radius:13px; background:#194351b8; }.existing-note b { font-size:14px; }.existing-note p { margin:4px 0 0; font-size:12px; color:#bbd7df; }button { border:1px solid #7da7c76e; border-radius:10px; background:#244d6c; color:#eef7ff; padding:10px 17px; font:inherit; cursor:pointer; }button:hover { background:#32658b; }button:disabled { opacity:.5; cursor:default; }.primary { background:#4c8bb8; border-color:#9ecbea; }.navigation { display:flex; align-items:center; flex-wrap:wrap; gap:12px; margin-top:24px; }.navigation>span { margin-right:auto; color:#bad0e2; font-size:12px; }.message { padding:12px 17px; border-radius:11px; background:#17454ddd; color:#d9f4ed; border:1px solid #6daeb34d; margin:0 0 18px; font-size:13px; line-height:1.8; }.message.error { background:#613f38dd; border-color:#c78c774d; color:#ffe5d6; }.completed { text-align:center; padding:42px 35px; }.complete-icon { width:58px; height:58px; margin:0 auto 22px; display:grid; place-items:center; border-radius:50%; background:#317e85; font-size:28px; }.completed>p { color:#c0d9eb; line-height:1.9; }.complete-actions { display:flex; justify-content:center; flex-wrap:wrap; gap:14px; margin-top:27px; }.loading { text-align:center; padding:65px; }
@media(max-width:850px) { .setup { padding-top:8px; }.intro { gap:14px; }.wordmark { width:55px; height:55px; border-radius:16px; }h1 { font-size:21px; }.steps { gap:6px; }.steps li { font-size:11px; gap:6px; }.fields.two,.modes { grid-template-columns:1fr; }.panel { padding:23px 20px; }.navigation>span { width:100%; }.file-row { flex-wrap:wrap; } }
</style>
