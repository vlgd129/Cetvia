<script setup lang="ts">
defineProps<{
  title: string
  desc: string
}>()
</script>

<template>
  <section class="card">
    <header class="card-head">
      <b>{{ title }}</b>
      <span class="badge">S2 迁移中</span>
    </header>
    <div class="card-body">
      <div class="ph">
        <div class="ph-icon">🐳</div>
        <p class="ph-desc">{{ desc }}</p>
        <p class="ph-note">这一页的数据接口已就绪，S2 会从旧网页版逐步迁过来。</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.card {
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  box-shadow: var(--wc-shadow);
  overflow: hidden;
  margin-top: 0;
}
.card-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 12px 18px 10px;
  border-bottom: 1px solid var(--wc-line);
  background: linear-gradient(180deg, rgba(44, 96, 146, 0.85), rgba(26, 68, 110, 0.85));
}
.card-head b {
  font-size: 13.5px;
  color: var(--wc-ink);
}
.badge {
  font-size: 11.5px;
  padding: 2px 10px;
  border-radius: 10px;
  background: #e5f3e6;
  color: #3e7a49;
  border: 1px solid #c3dfc6;
}
.card-body {
  padding: 26px 18px 34px;
}
.ph {
  text-align: center;
}
.ph-icon {
  font-size: 40px;
  margin-bottom: 10px;
}
.ph-desc {
  margin: 0 0 6px;
  font-size: 13.5px;
  color: #d3e5f7;
}
.ph-note {
  margin: 0;
  font-size: 12px;
  color: var(--wc-muted-2);
}
</style>
