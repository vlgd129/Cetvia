<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import { createDraftRead } from '@/api/panelDraft'
import { qqEnabled } from '@/stores/qqIntegration'
import { panelFeatures, panelFeaturesSave } from '@/api/endpoints'
import { showToast } from '@/components/toast'
import AppCard from '@/components/AppCard.vue'
import AppToggle from '@/components/AppToggle.vue'
import FieldRow from '@/components/FieldRow.vue'
import {
  FEATURE_GROUPS,
  FEATURE_LABELS,
  emptyFeatureModel,
  featureKeys,
  parseFeatures,
} from './types'

const props = defineProps<{ compact?: boolean }>()
const behaviorKeys = new Set([
  'sendMessage', 'collectSticker', 'crossWindowToken', 'shareMemoryAcrossScopes',
  'voice', 'proactive', 'douyinImWatch', 'ashuRole', 'sharedSession',
])
const qqFeatures = new Set(['sendMessage', 'sticker', 'imageSend', 'collectSticker', 'crossWindowToken', 'douyinImWatch', 'ashuRole', 'sharedSession'])
const groups = computed(() => FEATURE_GROUPS
  .map(([name, keys]): [string, string[]] => [name, keys.filter(key =>
    (!props.compact || behaviorKeys.has(key)) && (qqEnabled.value || !qqFeatures.has(key)))])
  .filter(([, keys]) => keys.length))
const visibleKeys = computed(() => groups.value.flatMap(([, keys]) => keys))
const model = reactive<Record<string, boolean>>(emptyFeatureModel())
const baseline = ref<Record<string, boolean>>(emptyFeatureModel())

const loading = ref(true)
const loaded = ref(false)
const saving = ref(false)
const error = ref('')

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const readDraft = createDraftRead(() => JSON.stringify([model, baseline.value]))

function apply(next: Record<string, boolean>) {
  for (const k of featureKeys()) model[k] = next[k]
  baseline.value = { ...next }
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    await readDraft(async () => parseFeatures(await panelFeatures()), next => {
      apply(next)
      loaded.value = true
    })
    activation.markFresh()
  } catch (e) {
    error.value = '读不到开关：' + msg(e)
  } finally {
    loading.value = false
  }
}

/** 待保存的改动（与上次读到的基准逐项比对） */
const dirtyKeys = computed(() =>
  visibleKeys.value.filter((key) => model[key] !== baseline.value[key]),
)
const dirtyCount = computed(() => dirtyKeys.value.length)

async function save() {
  if (saving.value || !dirtyCount.value) return
  const changes = Object.fromEntries(dirtyKeys.value.map(key => [key, model[key]]))
  const n = dirtyCount.value
  if (!window.confirm('保存这 ' + n + ' 项改动？部分设置会在下一轮生效。')) return
  saving.value = true
  try {
    const res = await panelFeaturesSave(changes)
    if (res && typeof res === 'object' && 'features' in res) {
      apply(parseFeatures(res))
    } else {
      baseline.value = { ...baseline.value, ...changes }
    }
    showToast('已保存 ' + n + ' 项改动')
    activation.markFresh()
  } catch (e) {
    showToast('保存失败：' + msg(e), 'error')
  } finally {
    saving.value = false
  }
}

const activation = usePanelActivation(load, { canRefresh: () => !loaded.value || dirtyCount.value === 0 })
</script>

<template>
  <div>
    <div v-if="loading && !loaded" class="empty">读取中…</div>
    <div v-else-if="!loaded && error" class="empty" role="alert">
      {{ error }} <button class="btn" type="button" @click="load">重试</button>
    </div>
    <template v-else>
      <div v-if="error" class="degrade">{{ error }}（下面显示的是本页缓存）</div>

      <AppCard v-for="g in groups" :key="g[0]" :title="g[0]">
        <FieldRow
          v-for="k in g[1]"
          :key="k"
          :label="FEATURE_LABELS[k][0]"
          :hint="FEATURE_LABELS[k][1]"
        >
          <span class="state" :class="{ on: model[k] }">{{ model[k] ? '开' : '关' }}</span>
          <AppToggle
            :model-value="model[k] === true"
            :aria-label="FEATURE_LABELS[k][0]"
            :disabled="saving"
            @update:model-value="model[k] = $event"
          />
        </FieldRow>
      </AppCard>

      <div class="acts">
        <span v-if="dirtyCount > 0" class="dirty">未保存 {{ dirtyCount }} 项</span>
        <button class="btn" type="button" :disabled="loading || saving" @click="load">重新读取</button>
        <button class="btn primary" type="button" :disabled="loading || saving || !dirtyCount" @click="save">保存设置</button>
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
.degrade {
  margin: 0 0 12px;
  padding: 8px 14px;
  font-size: 12px;
  color: var(--wc-warn);
  background: rgba(231, 163, 62, 0.14);
  border: 1px solid rgba(231, 163, 62, 0.38);
  border-radius: var(--wc-radius-md);
}
.state {
  font-size: 12px;
  color: var(--wc-muted-2);
  min-width: 18px;
}
.state.on {
  color: var(--wc-ok);
}
.acts {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 10px;
  margin-top: 16px;
  flex-wrap: wrap;
}
.dirty {
  margin-right: auto;
  font-size: 12px;
  color: var(--wc-warn);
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
