<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useProfileStore } from '@/stores/profile'
import defaultAvatar from '/avatar-default.png'
const props = defineProps<{ imageSrc?: string | null; label?: string }>()
const profile = useProfileStore()
const failed = ref(false)
const source = computed(() => props.imageSrc ?? profile.avatarUrl ?? defaultAvatar)
watch(source, () => { failed.value = false })
</script>

<template>
  <span class="profile-avatar">
    <img v-if="!failed" :src="source" :alt="label || profile.displayName" @error="failed = true" />
    <span v-else class="profile-avatar-fallback" role="img" :aria-label="label || profile.displayName">C</span>
  </span>
</template>

<style scoped>
.profile-avatar{display:inline-flex;flex:0 0 auto;width:40px;height:40px;overflow:hidden;border-radius:12px;background:#12374f;vertical-align:middle}.profile-avatar img{width:100%;height:100%;object-fit:cover}.profile-avatar-fallback{display:grid;place-items:center;width:100%;height:100%;font:600 22px/1 'Segoe UI',sans-serif;color:white}
</style>
