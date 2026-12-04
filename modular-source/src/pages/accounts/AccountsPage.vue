<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import { createDraftRead } from '@/api/panelDraft'
import { panelWhitelist, panelWhitelistSave } from '@/api/endpoints'
import { showToast } from '@/components/toast'
import AppCard from '@/components/AppCard.vue'
import FieldRow from '@/components/FieldRow.vue'
import { emptyWhitelist, parseWhitelist } from './types'
import type { IdBucket, IdField, WhitelistData } from './types'

const access = reactive<WhitelistData>(emptyWhitelist())
const ownerInput = ref('')
const addPriv = ref('')
const addGrp = ref('')

const loading = ref(false)
const saving = ref(false)
const error = ref('')
const loaded = ref(false)
const baseline = ref('')
const draftState = () => JSON.stringify({ access, owner: ownerInput.value })
const dirty = computed(() => loaded.value && baseline.value !== draftState())
const readDraft = createDraftRead(() => JSON.stringify([draftState(), baseline.value, addPriv.value, addGrp.value]))

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function load() {
  loading.value = true
  error.value = ''
  try {
    await readDraft(async () => parseWhitelist(await panelWhitelist()), d => {
      access.allow = d.allow
      access.deny = d.deny
      access.ownerQQ = d.ownerQQ
      ownerInput.value = d.ownerQQ == null ? '' : String(d.ownerQQ)
      loaded.value = true
      baseline.value = draftState()
    })
    activation.markFresh()
  } catch (e) {
    error.value = '读不到白名单：' + msg(e)
  } finally {
    loading.value = false
  }
}

/** 删除 chip：先 confirm（旧版是点了直接删，这里按要求加了确认） */
function remove(bucket: IdBucket, field: IdField, id: string | number) {
  if (!window.confirm('确定移除 ' + String(id) + ' 吗？')) return
  access[bucket][field] = access[bucket][field].filter((x) => String(x) !== String(id))
}

/** 新增：去重后 push（Number(v) || v 与旧版一致） */
function add(bucket: IdBucket, field: IdField, raw: string) {
  const v = raw.trim()
  if (!v) return
  if (!access[bucket][field].some((x) => String(x) === v)) {
    access[bucket][field].push(Number(v) || v)
  }
}

async function save() {
  saving.value = true
  // 与旧版一致：ownerQQ 为空时不带该字段（后端保持原值）
  const payload: Record<string, unknown> = { allow: access.allow, deny: access.deny }
  const ownerVal = ownerInput.value.trim()
  if (ownerVal) payload.ownerQQ = ownerVal
  try {
    const res = await panelWhitelistSave(payload)
    // 照旧版：返回缺字段时沿用本地值（后端始终回 allow/deny/ownerQQ，实际无差异）
    const o = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>
    const parsed = parseWhitelist(res)
    access.allow = o.allow ? parsed.allow : access.allow
    access.deny = o.deny ? parsed.deny : access.deny
    access.ownerQQ = 'ownerQQ' in o ? parsed.ownerQQ : access.ownerQQ
    ownerInput.value = access.ownerQQ == null ? '' : String(access.ownerQQ)
    baseline.value = draftState()
    activation.markFresh()
    showToast('白名单已保存并立即生效')
  } catch (e) {
    showToast('保存失败：' + msg(e), 'error')
  } finally {
    saving.value = false
  }
}

function addPrivate() {
  add('allow', 'private', addPriv.value)
  addPriv.value = ''
}

function addGroup() {
  add('allow', 'groups', addGrp.value)
  addGrp.value = ''
}

const activation = usePanelActivation(load, { canRefresh: () => !dirty.value && !addPriv.value && !addGrp.value })
</script>

<template>
  <div>
    <div v-if="!loaded && loading" class="empty">读取中…</div>
    <div v-else-if="!loaded && error" class="empty">{{ error }}</div>
    <template v-else>
      <AppCard title="管理员" hint="只有这个号能用管理工具">
        <FieldRow label="管理员 QQ">
          <input v-model="ownerInput" type="text" class="text-input" />
        </FieldRow>
      </AppCard>

      <AppCard title="允许的私聊" hint="这些 QQ 找她说话她会回">
        <FieldRow label="已允许">
          <div class="chip-wrap">
            <span v-for="id in access.allow.private" :key="'ap-' + id" class="chip">
              {{ id }}<b @click="remove('allow', 'private', id)">×</b>
            </span>
            <span v-if="!access.allow.private.length" class="empty-line">（空）</span>
          </div>
        </FieldRow>
        <FieldRow label="新增私聊 QQ">
          <input v-model="addPriv" type="text" placeholder="QQ 号" class="text-input" />
          <button class="btn" type="button" :disabled="saving" @click="addPrivate">添加</button>
        </FieldRow>
      </AppCard>

      <AppCard title="允许的群" hint="群号，进别的群她不会说话">
        <FieldRow label="已允许">
          <div class="chip-wrap">
            <span v-for="id in access.allow.groups" :key="'ag-' + id" class="chip">
              {{ id }}<b @click="remove('allow', 'groups', id)">×</b>
            </span>
            <span v-if="!access.allow.groups.length" class="empty-line">（空）</span>
          </div>
        </FieldRow>
        <FieldRow label="新增群号">
          <input v-model="addGrp" type="text" placeholder="群号" class="text-input" />
          <button class="btn" type="button" :disabled="saving" @click="addGroup">添加</button>
        </FieldRow>
      </AppCard>

      <AppCard title="拉黑" hint="黑名单优先于白名单">
        <FieldRow label="拉黑私聊">
          <div class="chip-wrap">
            <span v-for="id in access.deny.private" :key="'dp-' + id" class="chip">
              {{ id }}<b @click="remove('deny', 'private', id)">×</b>
            </span>
            <span v-if="!access.deny.private.length" class="empty-line">（空）</span>
          </div>
        </FieldRow>
        <FieldRow label="拉黑群">
          <div class="chip-wrap">
            <span v-for="id in access.deny.groups" :key="'dg-' + id" class="chip">
              {{ id }}<b @click="remove('deny', 'groups', id)">×</b>
            </span>
            <span v-if="!access.deny.groups.length" class="empty-line">（空）</span>
          </div>
        </FieldRow>
      </AppCard>

      <div class="acts">
        <button class="btn" type="button" :disabled="loading || saving" @click="load">重新读取</button>
        <button class="btn primary" type="button" :disabled="loading || saving" @click="save">保存白名单</button>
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
.empty-line {
  color: var(--wc-muted-2);
  font-size: 12.5px;
}
.text-input {
  width: 180px;
  padding: 7px 10px;
  border: 1px solid rgba(160, 200, 245, 0.30);
  border-radius: var(--wc-radius-sm);
  background: rgba(12, 36, 60, 0.85);
  font: 13px 'Segoe UI', 'Microsoft YaHei', sans-serif;
  color: var(--wc-ink);
  text-align: left;
}
.text-input:focus {
  outline: 2px solid #c9d8ea;
  border-color: #b9cbe0;
}
.chip-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #f3ece1;
  border: 1px solid #e0d3c1;
  border-radius: 16px;
  padding: 3px 10px;
  font-size: 12.5px;
  color: #d3e5f7;
  margin: 3px 6px 3px 0;
}
.chip b {
  cursor: pointer;
  color: #b08b6a;
  font-weight: 600;
}
.chip b:hover {
  color: #a4512f;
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
