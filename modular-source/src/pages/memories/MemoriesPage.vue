<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { memoriesKey, memoriesRead, usePanelRead, usePanelRefresh } from '@/api/panelReads'
import AppCard from '@/components/AppCard.vue'
import { MEM_LEVELS, emptyMemories, formatUpdatedAt } from './types'

/**
 * 我的记忆（只读）。
 * 数据形状与筛选逻辑照旧版 renderMemories()：8 个 level tab + 关键词搜索（回车触发）+
 * 「只看有效 / 含已归档」切换；没有前端分页（后端每层 60 条、合并最多 180 条）。
 */

interface MemFilter {
  level: string
  q: string
  status: 'active' | 'all'
}

/** 旧版筛选条件是模块级变量，切页回来还保留；这里用 sessionStorage 达到同样效果 */
const FILTER_KEY = 'wc.memories.filter'

function readFilter(): MemFilter {
  try {
    const raw = window.sessionStorage.getItem(FILTER_KEY)
    if (raw) {
      const o = JSON.parse(raw) as Record<string, unknown>
      const lv = typeof o.level === 'string' ? o.level : ''
      return {
        level: MEM_LEVELS.some(([k]) => k === lv) ? lv : 'all',
        q: typeof o.q === 'string' ? o.q : '',
        status: o.status === 'all' ? 'all' : 'active',
      }
    }
  } catch {
    /* sessionStorage 不可用：用默认筛选 */
  }
  return { level: 'all', q: '', status: 'active' }
}

const filter = readFilter()
const level = ref(filter.level)
const q = ref(filter.q)
const query = ref(filter.q)
const status = ref<'active' | 'all'>(filter.status)

const { data, loading, error, stale, refresh } = usePanelRead(
  () => memoriesKey(level.value, query.value, status.value),
  () => memoriesRead(level.value, query.value, status.value),
)
const view = computed(() => data.value ?? emptyMemories())
const loaded = computed(() => data.value !== undefined)
const count = computed(() => view.value.items.length)
const emptyText = computed(() => (query.value ? '没有匹配的记忆。' : '还没有记忆。'))

function load(force = false) {
  query.value = q.value.trim()
  try {
    window.sessionStorage.setItem(FILTER_KEY, JSON.stringify({ level: level.value, q: query.value, status: status.value }))
  } catch {
    /* 存储不可用。 */
  }
  return refresh(force)
}

function pickLevel(k: string) {
  if (k === level.value) return
  level.value = k
  void load()
}

/** 搜索：与旧版一样先 trim 再查 */
function search() {
  q.value = q.value.trim()
  void load()
}

function toggleStatus() {
  status.value = status.value === 'active' ? 'all' : 'active'
  void load()
}

onMounted(() => {
  void load()
})
usePanelRefresh(() => void load(true))
</script>

<template>
  <div>
    <div v-if="stale" class="degrade" role="status">已过期 · {{ error }}</div>
    <div v-if="!loaded && loading" class="empty">读取中…</div>
    <div v-else-if="!loaded && error" class="empty">{{ error }}</div>
    <template v-else>
      <section class="card">
        <div class="card-body">
          <div class="tabs">
            <button
              v-for="[k, label] in MEM_LEVELS"
              :key="k"
              type="button"
              class="btn"
              :class="{ primary: level === k }"
              @click="pickLevel(k)"
            >
              {{ label }}
              <span v-if="view.counts[k] !== undefined" class="cnt">{{ view.counts[k] }}</span>
            </button>
          </div>
          <div class="tools">
            <input
              v-model="q"
              type="text"
              class="text-input"
              placeholder="搜内容/标题/关键词"
              @keydown.enter.prevent="search"
            />
            <button type="button" class="btn" :disabled="loading" @click="search">搜索</button>
            <button type="button" class="btn" :disabled="loading" @click="toggleStatus">
              {{ status === 'active' ? '只看有效' : '含已归档' }}
            </button>
            <button type="button" class="btn" :disabled="loading" @click="load(true)">重新读取</button>
            <span class="muted">共 {{ count }} 条</span>
          </div>
        </div>
      </section>

      <AppCard
        v-for="m in view.items"
        :key="m.level + ':' + m.id"
        :title="'[' + m.level + '] ' + (m.title || '(无标题)')"
        :hint="formatUpdatedAt(m.updatedAt)"
      >
        <div class="content">{{ m.content }}</div>
        <div
          v-if="m.project || m.keywords || m.importance !== null || (m.status && m.status !== 'active')"
          class="meta"
        >
          <span v-if="m.project">项目：{{ m.project }}</span>
          <span v-if="m.importance !== null">重要度：{{ m.importance }}</span>
          <span v-if="m.status && m.status !== 'active'">状态：{{ m.status }}</span>
          <span v-if="m.keywords">关键词：{{ m.keywords }}</span>
        </div>
      </AppCard>

      <div v-if="!view.items.length" class="empty">{{ emptyText }}</div>
    </template>
  </div>
</template>

<style scoped>
.empty {
  color: var(--wc-muted-2);
  font-size: 13px;
  padding: 20px 0;
}
.card {
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  box-shadow: var(--wc-shadow);
  overflow: hidden;
}
.card-body {
  padding: 10px 18px 12px;
}
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 0 8px;
}
.tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 2px 0 4px;
}
.cnt {
  margin-left: 4px;
  font-size: 11.5px;
  opacity: 0.72;
}
.text-input {
  width: 260px;
  padding: 7px 10px;
  border: 1px solid rgba(160, 200, 245, 0.30);
  border-radius: var(--wc-radius-sm);
  background: rgba(12, 36, 60, 0.85);
  font: 13px 'Segoe UI', 'Microsoft YaHei', sans-serif;
  color: var(--wc-ink);
}
.text-input:focus {
  outline: 2px solid #c9d8ea;
  border-color: #b9cbe0;
}
.content {
  font-size: 13px;
  line-height: 1.85;
  color: #d3e5f7;
  padding: 8px 0 6px;
  white-space: pre-wrap;
  word-break: break-word;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 12px;
  color: var(--wc-muted-2);
  padding: 0 0 6px;
}
.degrade {
  margin-top: 14px;
  padding: 8px 14px;
  font-size: 12px;
  color: var(--wc-alert-ink);
  background: var(--wc-alert-bg);
  border: 1px solid var(--wc-alert-line);
  border-radius: var(--wc-radius-md);
}
.btn {
  border: 1px solid rgba(160, 200, 245, 0.38);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  color: #d3e5f7;
  padding: 6px 13px;
  border-radius: 9px;
  font-size: 12.5px;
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
.muted {
  color: var(--wc-muted-2);
  font-size: 12px;
}
</style>
