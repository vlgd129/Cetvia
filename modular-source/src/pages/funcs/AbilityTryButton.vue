<script setup lang="ts">
import { ref } from 'vue'
import { openChatDraft, type ChatAbility } from '@/api/chatHandoff'

const props = defineProps<{ ability: ChatAbility; prompt: string; name: string; disabled?: boolean }>()
const opening = ref(false)
const error = ref('')
async function open() {
  if (opening.value || props.disabled) return
  opening.value = true
  error.value = ''
  try { await openChatDraft(props.prompt, props.ability) }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '未能打开聊天草稿，请重试。' }
  finally { opening.value = false }
}
</script>
<template>
  <button type="button" class="tool-button primary" :disabled="disabled || opening" :aria-label="'试用能力：' + name" @click="open">
    {{ opening ? '正在打开…' : '试用能力' }}
  </button>
  <span v-if="error" class="tool-error" role="alert">{{ error }}</span>
</template>
