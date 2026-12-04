<script setup lang="ts">
import { computed, ref } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import { createDraftRead } from '@/api/panelDraft'
import { panelParams, panelParamsSave } from '@/api/endpoints'
import { showToast } from '@/components/toast'
import AppCard from '@/components/AppCard.vue'
import AppToggle from '@/components/AppToggle.vue'
import FieldRow from '@/components/FieldRow.vue'
import { FIELDS, GROUP_NAMES, parseParamsData } from './types'
import type { ParamFieldDef, ParamGroupKey, ParamsData, ParamsModel } from './types'

/** 分组渲染列表：Object.keys 顺序即旧版渲染顺序 */
const groups = computed(() =>
  (Object.keys(FIELDS) as ParamGroupKey[]).map((key) => ({
    key,
    title: GROUP_NAMES[key],
    fields: FIELDS[key],
  })),
)

/** 服务端读到的参数（标脏比对基准） */
const baseline = ref<ParamsData | null>(null)
/** 编辑模型：布尔字段 boolean，数字字段输入框原文 string */
const model = ref<ParamsModel>({})

const loading = ref(false)
const saving = ref(false)
const error = ref('')

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** 某字段的“有效基准值”：后端没给时用 FIELDS 默认值（与旧版 render 时的 def 回退一致） */
function effectiveDef(g: ParamGroupKey, f: ParamFieldDef): number | boolean {
  const v = baseline.value && baseline.value[g] ? baseline.value[g][f.id] : undefined
  return v !== undefined ? v : f.def
}

/** 改动即标脏：与基准逐一比对 */
const dirtyFields = computed(() => {
  const out: Array<{ g: ParamGroupKey; f: ParamFieldDef }> = []
  for (const g of Object.keys(FIELDS) as ParamGroupKey[]) {
    for (const f of FIELDS[g]) {
      const cur = model.value[g] ? model.value[g][f.id] : undefined
      const base = effectiveDef(g, f)
      if (typeof f.def === 'boolean') {
        if (cur === true && base !== true) out.push({ g, f })
        if (cur !== true && base === true) out.push({ g, f })
      } else if (Number(cur) !== Number(base)) {
        out.push({ g, f })
      }
    }
  }
  return out
})
const hasChanges = computed(() => dirtyFields.value.length > 0)
const readDraft = createDraftRead(() => JSON.stringify([model.value, baseline.value]))

/** 用服务端数据重建编辑模型：数字转字符串，缺字段回落默认值 */
function initModel(data: ParamsData | null) {
  const m: ParamsModel = {}
  for (const g of Object.keys(FIELDS) as ParamGroupKey[]) {
    m[g] = {}
    for (const f of FIELDS[g]) {
      const v = data && data[g] && data[g][f.id] !== undefined ? data[g][f.id] : f.def
      m[g][f.id] = typeof f.def === 'boolean' ? Boolean(v) : String(v)
    }
  }
  model.value = m
}

/**
 * 收集提交体：深拷贝基准再覆写全部字段（与旧版 collect() 等价）。
 * 注意：桥接 writePanelParams 是与 PANEL_DEFAULTS 合并而不是与已存文件合并，
 * 所以必须提交全量 params —— 只提交改动字段会把其余自定义值重置回默认。
 */
function collectFull(): ParamsData {
  const out: ParamsData = baseline.value ? (JSON.parse(JSON.stringify(baseline.value)) as ParamsData) : {}
  for (const g of Object.keys(FIELDS) as ParamGroupKey[]) {
    out[g] = out[g] || {}
    for (const f of FIELDS[g]) {
      const cur = model.value[g] ? model.value[g][f.id] : undefined
      if (typeof f.def === 'boolean') {
        out[g][f.id] = Boolean(cur)
        continue
      }
      // PARAM_VALIDATE_V1（修 GPT 审查 #7）：空串 / 非数字 / 非有限值**不能变成 0**，
      // 一律保留原来的值（baseline），避免一次手滑把参数清零。
      const raw = String(cur ?? '').trim()
      const num = raw === '' ? NaN : Number(raw)
      const prev = out[g]?.[f.id]
      const fallback = typeof prev === 'number' ? prev : Number(f.def) || 0
      out[g][f.id] = Number.isFinite(num) ? num : fallback
    }
  }
  return out
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    await readDraft(async () => parseParamsData((await panelParams()).params), data => {
      baseline.value = data
      initModel(data)
    })
    activation.markFresh()
  } catch (e) {
    error.value = '读不到参数：' + msg(e)
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!hasChanges.value) {
    showToast('没有改动，无需保存')
    return
  }
  saving.value = true
  try {
    const payload = collectFull()
    const res = await panelParamsSave(payload)
    const next = parseParamsData(res.params) || payload
    baseline.value = next
    initModel(next)
    activation.markFresh()
    showToast('已保存，下一次心跳生效')
  } catch (e) {
    showToast('保存失败：' + msg(e), 'error')
  } finally {
    saving.value = false
  }
}

const activation = usePanelActivation(load, { canRefresh: () => !baseline.value || !hasChanges.value })

// 首屏先用默认值填好模型：模板里 model[grp.key][f.id] 才不会在数据到达前崩
initModel(null)
</script>

<template>
  <div>
    <div v-if="loading && !baseline" class="empty">读取中…</div>
    <div v-else-if="error && !baseline" class="empty">{{ error }}</div>
    <template v-else>
      <AppCard
        v-for="grp in groups"
        :key="grp.key"
        :title="grp.title"
        :hint="grp.fields.length + ' 项'"
      >
        <FieldRow v-for="f in grp.fields" :key="f.id" :label="f.label" :hint="f.hint">
          <AppToggle
            v-if="typeof f.def === 'boolean'"
            :model-value="model[grp.key][f.id] === true"
            @update:model-value="model[grp.key][f.id] = $event"
          />
          <template v-else>
            <input
              :value="String(model[grp.key][f.id])"
              type="number"
              step="any"
              class="num-input"
              @input="model[grp.key][f.id] = ($event.target as HTMLInputElement).value"
            />
            <span v-if="f.unit" class="unit">{{ f.unit }}</span>
          </template>
        </FieldRow>
      </AppCard>

      <div class="acts">
        <button class="btn" type="button" :disabled="loading || saving" @click="load">重新读取</button>
        <button class="btn primary" type="button" :disabled="loading || saving" @click="save">保存参数</button>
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
.num-input {
  width: 130px;
  padding: 7px 10px;
  border: 1px solid rgba(160, 200, 245, 0.30);
  border-radius: var(--wc-radius-sm);
  background: rgba(12, 36, 60, 0.85);
  font: 13px 'Segoe UI', 'Microsoft YaHei', sans-serif;
  color: var(--wc-ink);
  text-align: right;
}
.num-input::-webkit-outer-spin-button,
.num-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.num-input:focus {
  outline: 2px solid #c9d8ea;
  border-color: #b9cbe0;
}
.unit {
  font-size: 12px;
  color: var(--wc-muted);
  min-width: 22px;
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
