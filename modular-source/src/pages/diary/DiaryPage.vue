<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { diaryRead, usePanelRead, usePanelRefresh } from '@/api/panelReads'
import AppCard from '@/components/AppCard.vue'
import { mdLite } from '@/utils/markdown'
import { countLines, emptyDiary, formatMtime } from './types'
import type { DiarySource } from './types'

/**
 * 日记（只读）。
 * 数据照旧版 renderDiary()：GET /api/panel/diary 返回三个来源文件
 * （由桥接返回的来源）。旧版是三个卡片纵向堆着，这里改成来源选择器 + 单篇阅读，
 * 正文从「等宽纯文本」升级成轻量 markdown（标题/段落/列表/引用）。
 */

const active = ref(0)
const { data, loading, error, stale, refresh } = usePanelRead('diary', diaryRead)
const sources = computed(() => data.value ?? emptyDiary())
const loaded = computed(() => data.value !== undefined)
watch(sources, next => { if (active.value >= next.length) active.value = 0 })

/** 当前选中来源；数据没到时为 null，模板走空态，不碰深层字段 */
const current = computed<DiarySource | null>(() => {
  const cur = sources.value[active.value]
  return cur ?? null
})

const bodyHtml = computed(() => {
  const cur = current.value
  return cur && cur.exists ? mdLite(cur.text) : ''
})

const lines = computed(() => {
  const cur = current.value
  return cur && cur.exists ? countLines(cur.text) : 0
})

const hintText = computed(() => {
  const cur = current.value
  if (!cur) return ''
  if (!cur.exists) return '还没有这个文件'
  const when = formatMtime(cur.mtime)
  return lines.value + ' 行' + (when ? ' · 更新 ' + when : '')
})

onMounted(() => void refresh())
usePanelRefresh(() => void refresh(true))
</script>

<template>
  <div>
    <div v-if="stale" class="degrade" role="status">已过期 · {{ error }}</div>
    <div v-if="!loaded && loading" class="empty">读取中…</div>
    <div v-else-if="!loaded && error" class="empty">{{ error }}</div>
    <div v-else-if="!sources.length" class="empty">还没有日记。</div>
    <template v-else>
      <div class="source-bar">
        <button
          v-for="(s, i) in sources"
          :key="s.who + '-' + i"
          type="button"
          class="btn"
          :class="{ primary: active === i }"
          @click="active = i"
        >
          {{ s.who }}的日记
          <span v-if="!s.exists" class="missing">未生成</span>
        </button>
        <button type="button" class="btn" :disabled="loading" @click="refresh(true)">重新读取</button>
      </div>

      <AppCard v-if="current" :title="current.who + '的日记'" :hint="hintText">
        <div v-if="current.exists" class="md-body" v-html="bodyHtml"></div>
        <div v-else class="empty">（空）</div>
      </AppCard>
    </template>
  </div>
</template>

<style scoped>
.empty {
  color: var(--wc-muted-2);
  font-size: 13px;
  padding: 20px 0;
}
.source-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.missing {
  margin-left: 5px;
  font-size: 11px;
  opacity: 0.7;
}
.md-body {
  padding: 10px 0 12px;
  max-height: 62vh;
  overflow: auto;
  font-size: 13.5px;
  line-height: 1.85;
  color: #d3e5f7;
}
.md-body :deep(h2) {
  font-size: 17px;
  margin: 14px 0 6px;
  color: var(--wc-ink);
}
.md-body :deep(h3) {
  font-size: 15px;
  margin: 14px 0 4px;
  color: var(--wc-ink);
}
.md-body :deep(h4) {
  font-size: 13.5px;
  margin: 12px 0 3px;
  color: #b2cde5;
}
.md-body :deep(p) {
  margin: 5px 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.md-body :deep(blockquote) {
  margin: 8px 0;
  padding: 6px 12px;
  border-left: 2px solid var(--wc-action);
  color: var(--wc-ink-2);
  font-size: 13px;
  background: var(--wc-control);
}
.md-body :deep(ul) {
  margin: 4px 0;
  padding-left: 22px;
}
.md-body :deep(li) {
  margin: 3px 0;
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
</style>
