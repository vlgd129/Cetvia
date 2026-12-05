<script setup lang="ts">
import { useProfileStore } from '@/stores/profile'
import CetviaProfileAvatar from './CetviaProfileAvatar.vue'
defineProps<{ detail?: string }>()
const profile = useProfileStore()
</script>
<template>
  <section class="profile-hero" data-testid="profile-hero">
    <CetviaProfileAvatar class="profile-hero-avatar" />
    <div class="profile-hero-text">
      <h2>{{ profile.displayName }}<span v-if="profile.subtitle"> · {{ profile.subtitle }}</span></h2>
      <p v-if="profile.birthdayLabel" data-testid="profile-birthday">生日 {{ profile.birthdayLabel }}<template v-if="profile.daysTogether !== null"> · 相伴第 {{ profile.daysTogether }} 天</template></p>
      <p v-if="detail">{{ detail }}</p>
    </div>
    <router-link to="/personalization" class="profile-hero-edit">个性化设置</router-link>
  </section>
</template>
<style scoped>
.profile-hero {
  display: flex; align-items: center; flex-wrap: wrap; gap: 12px 20px;
  margin-bottom: 16px; padding: clamp(17px, 2.5vw, 28px);
  color: var(--wc-ink); background: var(--wc-panel); backdrop-filter: var(--wc-glass-filter);
  border: 1px solid var(--wc-line); border-radius: var(--wc-radius-lg); box-shadow: var(--wc-shadow);
}
.profile-hero-avatar { width: 64px; height: 64px; border-radius: 19px; border: 1px solid var(--wc-line); }
.profile-hero-text { flex: 1 1 175px; min-width: 0; text-shadow: var(--wc-text-shadow); }
.profile-hero h2 { margin: 0; font-size: clamp(21px, 2.3vw, 28px); font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.profile-hero h2 span { color: var(--wc-muted); font-size: 14px; font-weight: 400; }
.profile-hero p { margin: 4px 0 0; color: var(--wc-ink-2); font-size: 12px; }
.profile-hero-edit { display: inline-flex; padding: 7px 13px; border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm); font-size: 13px; white-space: nowrap; text-decoration: none; color: var(--wc-ink); background: var(--wc-control); }
.profile-hero-edit:hover { border-color: var(--wc-focus); }
</style>
