<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useRouter } from 'vue-router'
import { cetvia, type CetviaOnboardingStatus } from '@/cetvia'
import { markSetupComplete } from '@/stores/onboarding'
import FirstStarExperience from './FirstStarExperience.vue'

const props = defineProps<{ status: CetviaOnboardingStatus }>()
defineEmits<{ legacy: [] }>()
const router = useRouter()
const steps = [
  { id: 'model', title: '连接模型' }, { id: 'check', title: '环境自检' }, { id: 'memory', title: '本机记忆' },
  { id: 'persona', title: '伙伴人格' }, { id: 'chat', title: '试聊' }, { id: 'save', title: '保存设置' },
]
const complete = ref<Record<string, string>>({ ...props.status.setupSteps })
const index = ref(steps.findIndex(step => !complete.value[step.id]))
const welcome = ref(index.value === 0)
const modelAddress = ref<HTMLInputElement>()
const step = computed(() => steps[index.value])
const baseUrl = ref(props.status.savedModel?.baseUrl ?? '')
const model = ref(props.status.savedModel?.model ?? '')
const apiKey = ref('')
const name = ref(props.status.savedPersona?.name ?? '')
const template = ref(props.status.savedPersona?.template ?? 'friendly')
const instructions = ref(props.status.savedPersona?.instructions ?? '')
const savedKeyEndpoint = ref(props.status.savedModel?.hasApiKey ? props.status.savedModel.baseUrl : '')
const prompt = ref('你好！请用一句话介绍自己。')
const busy = ref(false)
const error = ref('')
const result = ref('')
const validated = ref(false)
function go(to: number) {
  index.value = to
  result.value = ''
  error.value = ''
  validated.value = false
}
function changed() { validated.value = false; result.value = ''; error.value = '' }
async function connect() {
  welcome.value = false
  await nextTick()
  modelAddress.value?.focus()
}
async function act(skip = false) {
  if (busy.value || !cetvia) return
  const id = step.value.id
  if (!skip && validated.value) { go(index.value + 1); return }
  busy.value = true
  error.value = ''
  try {
    if (id === 'save') {
      const response = await cetvia.distributionSave()
      if (!response.ok) throw Error(response.error || '保存失败。')
      markSetupComplete()
      await router.replace(response.providerChat ? '/chat' : '/funcs')
      return
    }
    const data = id === 'model' ? { baseUrl: baseUrl.value, model: model.value, apiKey: apiKey.value }
      : id === 'persona' ? { name: name.value, template: template.value, instructions: instructions.value }
      : id === 'chat' ? { prompt: prompt.value } : {}
    const response = await cetvia.distributionStep({ ...data, step: id, skip })
    if (!response.ok) throw Error(response.error || '操作失败，请重试。')
    if (id === 'model') {
      const endpoint = baseUrl.value.trim().replace(/\/+$/, '')
      savedKeyEndpoint.value = !skip && (apiKey.value || endpoint === savedKeyEndpoint.value) ? endpoint : ''
      apiKey.value = ''
    }
    complete.value[id] = skip ? 'skipped' : 'done'
    if (id === 'model' || id === 'persona') delete complete.value.chat
    if (skip) { go(index.value + 1); return }
    result.value = response.message || '已完成。'
    validated.value = true
  } catch (e) { error.value = e instanceof Error ? e.message : '操作失败，请重试。' }
  finally { busy.value = false }
}
</script>

<template>
  <FirstStarExperience v-if="welcome" @connect="connect" @advanced="$emit('legacy')" />
  <main v-else class="wizard">
    <h1>设置你的 Cetvia</h1>
    <p class="progress">第 {{ index + 1 }} 步 / {{ steps.length }}</p>
    <div class="card">
      <h2>{{ step.title }}</h2>
      <fieldset :disabled="busy" @input="changed">
        <template v-if="step.id === 'model'">
          <label>模型服务地址<input ref="modelAddress" v-model="baseUrl" placeholder="https://服务地址/v1" autocomplete="off" /></label>
          <label>模型名称<input v-model="model" placeholder="填写服务端提供的模型 ID" /></label>
          <label>API Key<input v-model="apiKey" type="password" autocomplete="new-password"
            :placeholder="savedKeyEndpoint && baseUrl.trim().replace(/\/+$/, '') === savedKeyEndpoint ? '留空沿用此地址已保存的凭据' : '本机免密服务可留空'" /></label>
          <p>测试会向你填写的服务发送一句简短问候。凭据使用当前 Windows 用户的密钥加密保存。</p>
        </template>
        <p v-else-if="step.id === 'check'">检查本机能力服务、模块数量、监听端口和设置目录的写入权限。</p>
        <p v-else-if="step.id === 'memory'">检查这台电脑能否保存星辰。在聊天中第一次收藏时，你可以选择启用本机记忆。</p>
        <template v-else-if="step.id === 'persona'">
          <label>伙伴名字<input v-model="name" maxlength="64" /></label>
          <label>人格模板<select v-model="template"><option value="friendly">亲切伙伴</option><option value="custom">空白，自行填写</option></select></label>
          <label v-if="template === 'custom'">人格描述<textarea v-model="instructions" rows="4" maxlength="8192" /></label>
        </template>
        <label v-else-if="step.id === 'chat'">和伙伴说句话<textarea v-model="prompt" rows="3" maxlength="2000" /></label>
        <ul v-else><li v-for="item in steps.slice(0,-1)" :key="item.id">{{ item.title }} · {{ complete[item.id] === 'done' ? '已完成' : '已跳过' }}</li></ul>
      </fieldset>
      <p v-if="result" role="status" class="result">{{ result }}</p>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <footer>
        <button :disabled="busy" @click="index ? go(index-1) : welcome = true">上一步</button>
        <button v-if="step.id !== 'save'" :disabled="busy" @click="act(true)">跳过</button>
        <button class="primary" :disabled="busy" @click="act()">{{ busy ? '处理中…' : validated ? '继续' : error ? '重试' : ['测试连接','运行自检','检查记忆库','使用此人格','发送试聊','保存并进入'][index] }}</button>
      </footer>
    </div>
    <button v-if="index === 0" class="legacy" @click="$emit('legacy')">高级设置：连接已有桥接或配置内置 DSH</button>
  </main>
</template>

<style scoped>
.wizard{width:min(39rem,100%);margin:clamp(1rem,6vh,5rem) auto;padding:1.25rem;color:var(--wc-text,#e9f5ff)}
h1{font-size:1.75rem;margin:0}.progress,p,li{color:var(--wc-muted,#b1ccdf);line-height:1.7}.progress{margin:.3rem 0 1.5rem}
.card{padding:clamp(1.1rem,4vw,2.2rem);background:var(--wc-panel);border:1px solid #99c6e350;border-radius:1.25rem;backdrop-filter:var(--wc-glass-filter)}
h2{margin:0 0 1rem}fieldset{min-width:0;margin:0;padding:0;border:0}label{display:grid;gap:.3rem;margin:1rem 0}
input,textarea,select,button{font:inherit;color:inherit;border:1px solid #97bcdc60;border-radius:.6rem;background:var(--wc-panel,#122d43);padding:.6rem .8rem}input,textarea,select{min-width:0}
footer{display:flex;justify-content:flex-end;gap:.6rem;margin-top:1.5rem}button{cursor:pointer}.primary{background:#305e79;color:white}.legacy{margin-top:1rem;font-size:.875rem}
.error{color:#ffbcac}.result{white-space:pre-wrap;overflow-wrap:anywhere}
</style>
