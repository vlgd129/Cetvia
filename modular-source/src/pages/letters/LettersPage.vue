<script setup lang="ts">
import { computed, onMounted, reactive, watch } from 'vue'
import { lettersRead, usePanelRead, usePanelRefresh } from '@/api/panelReads'
import { mdLite } from '@/utils/markdown'
import { emptyLetters, formatAt } from './types'
import type { LetterThread } from './types'

/**
 * 信（只读）。
 * 数据照旧版 renderLetters()：GET /api/panel/letters 返回 threads；
 * 每个 thread = 一封来信 + 可能的若干回信（回信名形如「回信-关于花费.md」）。
 * 旧版把所有信全部铺开；这里改成卡片列表，点一条展开看正文（正文走轻量 markdown）。
 */

const { data, loading, error, stale, refresh } = usePanelRead('letters', lettersRead)
const threads = computed(() => data.value ?? emptyLetters())
const loaded = computed(() => data.value !== undefined)
const expanded = reactive<Record<string, boolean>>({})
watch(threads, next => {
  const ids = new Set(next.map(thread => thread.id))
  for (const key of Object.keys(expanded)) if (!ids.has(key)) delete expanded[key]
})

const allOpen = computed(() => threads.value.length > 0 && threads.value.every((t) => expanded[t.id]))

function toggle(id: string) {
  expanded[id] = !expanded[id]
}

function toggleAll() {
  const next = !allOpen.value
  for (const t of threads.value) expanded[t.id] = next
}

function letterHtml(t: LetterThread): string {
  return t.letter && t.letter.text ? mdLite(t.letter.text) : ''
}

function replyHtml(text: string): string {
  return mdLite(text)
}

onMounted(() => void refresh())
usePanelRefresh(() => void refresh(true))
</script>

<template>
  <div>
    <div v-if="stale" class="degrade" role="status">已过期 · {{ error }}</div>
    <div v-if="!loaded && loading" class="empty">读取中…</div>
    <div v-else-if="!loaded && error" class="empty">{{ error }}</div>
    <div v-else-if="!threads.length" class="empty">还没有信。</div>
    <template v-else>
      <div class="bar">
        <span class="muted">共 {{ threads.length }} 条（来信与回信串在一起）</span>
        <div class="bar-acts">
          <button type="button" class="btn" @click="toggleAll">{{ allOpen ? '全部收起' : '全部展开' }}</button>
          <button type="button" class="btn" :disabled="loading" @click="refresh(true)">重新读取</button>
        </div>
      </div>

      <section v-for="t in threads" :key="t.id" class="letter">
        <button
          type="button"
          class="letter-head"
          :aria-expanded="expanded[t.id] ? 'true' : 'false'"
          @click="toggle(t.id)"
        >
          <b>{{ t.title }}</b>
          <span class="when">{{ formatAt(t.at) }}</span>
          <span class="chev">{{ expanded[t.id] ? '▾' : '▸' }}</span>
        </button>

        <div v-if="expanded[t.id]" class="letter-body">
          <div v-if="t.status" class="status">状态：{{ t.status }}</div>

          <div v-if="letterHtml(t)" class="letter-text" v-html="letterHtml(t)"></div>
          <div v-else-if="t.letter" class="empty-line">（这封信没有正文）</div>
          <div v-else class="empty-line">（这封回信没有配上来信）</div>

          <template v-if="t.replies.length">
            <div v-for="(rep, i) in t.replies" :key="rep.name + '-' + i" class="reply">
              <div class="reply-who">↳ 回信：{{ rep.name }}</div>
              <div class="reply-box" v-html="replyHtml(rep.text)"></div>
            </div>
          </template>
          <div v-else class="empty-line">还没有回信</div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.empty {
  color: var(--wc-muted-2);
  font-size: 13px;
  padding: 20px 0;
}
.bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 2px;
}
.bar-acts {
  margin-left: auto;
  display: flex;
  gap: 8px;
}
.muted {
  color: var(--wc-muted-2);
  font-size: 12px;
}
.letter {
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  box-shadow: var(--wc-shadow);
  margin-top: 12px;
  overflow: hidden;
}
.letter-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  width: 100%;
  text-align: left;
  padding: 12px 18px 10px;
  border: 0;
  border-bottom: 1px solid transparent;
  background: linear-gradient(180deg, rgba(44, 96, 146, 0.85), rgba(26, 68, 110, 0.85));
  cursor: pointer;
  font-family: inherit;
  color: var(--wc-ink);
}
.letter-head:hover {
  background: var(--wc-warm);
}
.letter-head b {
  font-size: 13.5px;
}
.when {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--wc-muted-2);
}
.chev {
  font-size: 12px;
  color: var(--wc-muted);
}
.letter-body {
  padding: 2px 18px 14px;
  border-top: 1px solid var(--wc-line);
}
.status {
  font-size: 12.5px;
  color: var(--wc-muted);
  margin: 10px 0 8px;
}
.letter-text,
.reply-box {
  font-size: 13px;
  line-height: 1.8;
  color: #d3e5f7;
  max-height: 34vh;
  overflow: auto;
  background: var(--wc-control);
  border: 1px solid var(--wc-line);
  border-radius: 8px;
  padding: 10px 12px;
}
.reply-box {
  background: var(--wc-warm);
  border-color: var(--wc-line);
  color: var(--wc-ink);
  margin-top: 6px;
}
.letter-text :deep(h2),
.reply-box :deep(h2) {
  font-size: 16px;
  margin: 10px 0 5px;
}
.letter-text :deep(h3),
.reply-box :deep(h3) {
  font-size: 14.5px;
  margin: 12px 0 4px;
  color: var(--wc-ink);
}
.letter-text :deep(h4),
.reply-box :deep(h4) {
  font-size: 13px;
  margin: 10px 0 3px;
  color: #b2cde5;
}
.letter-text :deep(p),
.reply-box :deep(p) {
  margin: 5px 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.letter-text :deep(blockquote),
.reply-box :deep(blockquote) {
  margin: 8px 0;
  padding: 6px 12px;
  border-left: 2px solid var(--wc-action);
  color: var(--wc-ink-2);
  font-size: 12.5px;
}
.letter-text :deep(ul),
.reply-box :deep(ul) {
  margin: 4px 0;
  padding-left: 22px;
}
.letter-text :deep(li),
.reply-box :deep(li) {
  margin: 3px 0;
}
.reply-who {
  font-size: 12px;
  color: var(--wc-muted);
  margin-top: 12px;
}
.empty-line {
  font-size: 12px;
  color: var(--wc-muted-2);
  margin-top: 8px;
}
.degrade {
  margin-top: 12px;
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
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
