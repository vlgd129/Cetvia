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
.profile-hero{display:flex;align-items:center;gap:18px;margin:0 0 20px;padding:24px;border:1px solid #9bc7e52b;border-radius:17px;background:var(--wc-panel);backdrop-filter:var(--wc-glass-filter);color:#e9f5ff}.profile-hero-avatar{width:72px;height:72px;border-radius:20px;box-shadow:0 5px 20px #03162445}.profile-hero-text{min-width:0;flex:1}.profile-hero h2{font-size:23px;margin:0 0 6px;overflow-wrap:anywhere}.profile-hero h2 span{font-size:14px;font-weight:400;color:#b0cbdf}.profile-hero p{margin:2px 0;color:#b0cbdf;font-size:12px}.profile-hero-edit{font-size:12px;color:#c8e8ff;white-space:nowrap;text-decoration:none;border:1px solid #8ab3d44d;border-radius:9px;padding:8px 12px;background:#15436270}@media(max-width:700px){.profile-hero{flex-wrap:wrap}.profile-hero-edit{margin-left:90px}}
</style>
