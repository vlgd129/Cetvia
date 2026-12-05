<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { createModulePayload, type ModuleCreation, type ModuleTemplate, type LookupRow } from './registryModel'

defineProps<{ busy: boolean; disabled: boolean; serverError: string }>()
const emit = defineEmits<{ submit: [input: ModuleCreation]; cancel: [] }>()
const heading = ref<HTMLHeadingElement>()
const template = ref<ModuleTemplate>('text')
const name = ref('')
const description = ref('')
const customId = ref('')
const automaticId = 'custom-' + crypto.randomUUID().slice(0, 8)
const text = ref('')
const format = ref('')
const substitution = '{{text}}'
let nextRow = 0
const newRow = (): LookupRow & { id: number } => ({ id: nextRow++, key: '', value: '' })
const rows = ref([newRow()])
const validation = ref('')
const templates = [
  { value: 'text', icon: '¶', name: '固定内容', description: '返回一段固定的文字，例如介绍或常用回复。' },
  { value: 'format', icon: '{ }', name: '文字模板', description: '把输入文字放入指定位置，例如日报或笔记格式。' },
  { value: 'lookup', icon: '≡', name: '查询表', description: '根据关键词返回对应内容，例如术语释义。' },
] as const

function submit() {
  validation.value = ''
  try {
    const input = createModulePayload({
      id: customId.value.trim() || automaticId,
      name: name.value,
      description: description.value,
      template: template.value,
      text: template.value === 'format' ? format.value : text.value,
      rows: rows.value,
    })
    emit('submit', input)
  } catch (error) {
    validation.value = error instanceof Error ? error.message : String(error)
  }
}

onMounted(() => heading.value?.focus?.())
</script>

<template>
  <form class="tool-surface module-create" aria-labelledby="create-module-title" @submit.prevent="submit" @input="validation = ''">
    <header>
      <h3 id="create-module-title" ref="heading" tabindex="-1">创建自定义功能</h3>
      <p class="tool-note">选择一种模板，填好内容就能安装。</p>
    </header>
    <fieldset class="create-fields" :disabled="busy">
      <legend>功能类型</legend>
      <div class="template-options">
        <label v-for="option in templates" :key="option.value" class="template-option">
          <input v-model="template" type="radio" name="module-template" :value="option.value">
          <span class="template-name"><span aria-hidden="true">{{ option.icon }}</span>{{ option.name }}</span>
          <small>{{ option.description }}</small>
        </label>
      </div>
      <div class="create-meta">
        <label>功能名称<input v-model="name" name="name" maxlength="100" placeholder="例如：我的日报" required></label>
        <label>用途说明（可选）<input v-model="description" name="description" maxlength="800" placeholder="说明伙伴应在什么情况下使用此功能"></label>
      </div>
      <template v-if="template === 'lookup'">
        <div class="lookup-rows">
          <div v-for="(row, index) in rows" :key="row.id" class="lookup-row">
            <label>关键词<input v-model="row.key" maxlength="100" placeholder="例如：交付时间" required></label>
            <label>对应内容<input v-model="row.value" maxlength="800" placeholder="例如：周五下午五点" required></label>
            <button type="button" class="tool-button" :disabled="rows.length < 2" :aria-label="'删除第 ' + (index + 1) + ' 项'" @click="rows.splice(index, 1)">移除</button>
          </div>
        </div>
        <button type="button" class="tool-button" :disabled="rows.length >= 32" @click="rows.push(newRow())">＋ 添加一项</button>
      </template>
      <label v-else-if="template === 'format'">
        模板内容
        <small>用 <code>{{ substitution }}</code> 指定插入文字的位置。</small>
        <textarea v-model="format" name="format" rows="5" maxlength="8000" :placeholder="'今日进度\n' + substitution" required></textarea>
      </label>
      <label v-else>
        返回内容
        <textarea v-model="text" name="text" rows="5" maxlength="8000" placeholder="输入执行后要返回的文字" required></textarea>
      </label>
      <details class="create-advanced">
        <summary>模块 ID</summary>
        <label>自定义 ID（可选）
          <input v-model="customId" maxlength="48" autocomplete="off" spellcheck="false" :placeholder="automaticId">
          <small>以小写字母开头，可用小写字母、数字、连字符和下划线。留空时自动生成。</small>
        </label>
      </details>
    </fieldset>
    <p v-if="validation || serverError" class="tool-error" role="alert">{{ validation || serverError }}</p>
    <footer class="detail-actions create-actions">
      <button type="button" class="tool-button" :disabled="busy" @click="emit('cancel')">取消</button>
      <button type="submit" class="tool-button primary" :disabled="disabled">{{ busy ? '正在创建…' : '创建并安装' }}</button>
    </footer>
  </form>
</template>
