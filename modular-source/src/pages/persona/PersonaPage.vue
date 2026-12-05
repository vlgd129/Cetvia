<script setup lang="ts">
import { computed, ref } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import { createDraftRead } from '@/api/panelDraft'
import { rolesContent, rolesUpdate } from '@/api/endpoints'
import { showToast } from '@/components/toast'
import AppCard from '@/components/AppCard.vue'
import { parsePersonaContent, parsePersonaUpdate } from './types'
import { cetvia } from '@/cetvia'
import { useProfileStore } from '@/stores/profile'
import CetviaWorkspacePage from '@/pages/local/CetviaWorkspacePage.vue'

const profile = useProfileStore()
const localPersona = Boolean(cetvia?.workspaceRead)
// Use the actual local file stem rather than guessing from the display name.
const roleName = computed(() => profile.roleName)
const roleLabel = computed(() => profile.profile.name || profile.roleName || profile.displayName)

const text = ref('')
/** 上次从服务端读到/保存成功的基准，用于标脏 */
const loadedText = ref('')
const savedNote = ref('')

const loading = ref(false)
const saving = ref(false)
const error = ref('')
const ready = ref(false)

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

const charCount = computed(() => text.value.length + ' 字')
const dirty = computed(() => text.value !== loadedText.value)
const readDraft = createDraftRead(() => JSON.stringify([text.value, loadedText.value]))

async function load() {
  if (localPersona) return
  loading.value = true
  error.value = ''
  try {
    await readDraft(async () => {
      await profile.refresh()
      if (!roleName.value) throw new Error('请在 Cetvia 桌面应用中配置本机人格卡。')
      return parsePersonaContent(await rolesContent(roleName.value))
    }, d => {
      text.value = d.content
      loadedText.value = d.content
      savedNote.value = ''
      ready.value = true
    })
    activation.markFresh()
  } catch (e) {
    error.value = '读不到人格卡：' + msg(e)
  } finally {
    loading.value = false
  }
}

async function save() {
  if (saving.value) return
  const submittedText = text.value
  saving.value = true
  try {
    if (!roleName.value) throw new Error('尚未选择本机人格卡。')
    const res = parsePersonaUpdate(await rolesUpdate(roleName.value, submittedText))
    savedNote.value = res.warnings.length
      ? '⚠️ ' + res.warnings.length + ' 条警告'
      : '已保存 · ' + (res.chars || submittedText.length) + ' 字'
    loadedText.value = submittedText
    activation.markFresh()
    showToast('人格卡已保存，下一轮生效')
  } catch (e) {
    showToast('保存失败：' + msg(e), 'error')
  } finally {
    saving.value = false
  }
}

// The route is retained; switching panels keeps this unsaved draft in memory.
const activation = usePanelActivation(load, { canRefresh: () => !localPersona && !dirty.value })
</script>

<template>
  <CetviaWorkspacePage v-if="localPersona" page="persona" />
  <div v-else>
    <div v-if="!ready && loading" class="empty">读取中…</div>
    <div v-else-if="!ready && error" class="empty">{{ error }}</div>
    <template v-else>
      <AppCard title="人格卡正文" hint="改完点保存，下一轮唤醒生效">
        <div class="persona-row">
          <div class="lab">
            正文
            <span class="hint">当前角色「{{ roleLabel }}」</span>
          </div>
          <div class="ctl-col">
            <textarea v-model="text" class="ta" spellcheck="false"></textarea>
            <div class="meta">
              <span>{{ charCount }}</span>
              <span>{{ savedNote }}</span>
            </div>
          </div>
        </div>
      </AppCard>

      <div class="acts">
        <button class="btn" type="button" :disabled="loading || saving" @click="load">重新读取</button>
        <button class="btn primary" type="button" :disabled="saving" @click="save">保存人格卡</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.empty {
  color: var(--wc-muted-2);
  font-size: 13px;
  padding: 20px 0;
}
.persona-row {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 11px 0;
  border-bottom: 1px solid var(--wc-divider);
}
.persona-row:last-child {
  border-bottom: 0;
}
.lab {
  flex: 0 0 178px;
  font-size: 13.5px;
  color: #d3e5f7;
  padding-top: 8px;
}
.hint {
  display: block;
  font-size: 11px;
  color: var(--wc-muted-2);
  margin-top: 2px;
}
.ctl-col {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}
.ta {
  width: 100%;
  min-height: 52vh;
  padding: 12px 14px;
  border: 1px solid rgba(160, 200, 245, 0.30);
  border-radius: var(--wc-radius-sm);
  background: rgba(12, 36, 60, 0.85);
  font: 13px/1.85 'Microsoft YaHei', sans-serif;
  color: var(--wc-ink);
  resize: vertical;
}
.ta:focus {
  outline: 2px solid #c9d8ea;
  border-color: #b9cbe0;
}
.meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--wc-muted);
}
.acts {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 16px;
  flex-wrap: wrap;
}
.btn {
  border: 1px solid rgba(160, 200, 245, 0.38);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  color: #d3e5f7;
  padding: 7px 16px;
  border-radius: 9px;
  font-size: 13px;
  cursor: pointer;
  font-family: inherit;
  transition: filter 0.12s, background 0.12s;
}
.btn:hover {
  background: var(--wc-warm);
}
.btn.primary {
  background: linear-gradient(180deg, #7ba5da, var(--wc-accent));
  border-color: var(--wc-accent-deep);
  color: #fff;
}
.btn.primary:hover {
  filter: brightness(1.05);
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
