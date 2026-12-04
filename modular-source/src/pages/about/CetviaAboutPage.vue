<script setup lang="ts">
import { ref } from 'vue'
import { usePanelActivation } from '@/api/panelReads'
import AppCard from '@/components/AppCard.vue'
import CetviaProfileHero from '@/components/CetviaProfileHero.vue'
import { cetvia, type CetviaAbout, type SignatureStatus } from '@/cetvia'

const details = ref<CetviaAbout | null>(null)
const loading = ref(Boolean(cetvia?.about))
const statusLabels: Record<SignatureStatus, string> = {
  Valid: 'Windows 已验证',
  UnknownError: 'Windows 未能验证',
  NotTrusted: 'Windows 不信任此证书',
  NotSigned: '未签名',
  HashMismatch: '签名与文件不匹配',
  NotSupportedFileFormat: 'Windows 不支持此文件格式',
  Incompatible: 'Windows 不支持此签名',
  Unavailable: '无法读取 Windows 签名状态',
  NotApplicable: '当前未运行 Windows 发布版',
}

usePanelActivation(async () => {
  try {
    details.value = await cetvia?.about?.() ?? null
  } catch {
    // Keep the last verified signature visible if a background read fails.
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <CetviaProfileHero />
  <AppCard title="应用签名">
    <p v-if="loading" class="about-message" role="status">正在读取应用签名…</p>
    <template v-else-if="details">
      <dl class="about-details">
        <dt>应用版本</dt>
        <dd>{{ details.version }}</dd>
        <dt>签名发布者</dt>
        <dd>{{ details.publisher ?? '—' }}</dd>
        <dt>签名状态</dt>
        <dd>{{ statusLabels[details.status] }}</dd>
        <template v-if="details.thumbprint">
          <dt>证书指纹</dt>
          <dd><code>{{ details.thumbprint }}</code></dd>
        </template>
      </dl>
      <p v-if="details.selfIssued" class="about-message">此证书由发布者自行颁发。</p>
    </template>
    <p v-else class="about-message" role="status">无法读取桌面应用签名。</p>
  </AppCard>
  <AppCard title="连接与首次设置">
    <p class="about-message">可重新查看向导和创建桌面快捷方式。已有实例的资料会保留，切换连接方式前请先结束当前聊天。</p>
    <router-link class="about-link" to="/setup">打开设置向导</router-link>
  </AppCard>
</template>

<style scoped>
.about-details {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 10px 24px;
  margin: 14px 0;
}
.about-details dt,
.about-message {
  color: var(--wc-muted-2);
}
.about-link { display: inline-block; padding: 8px 15px; border: 1px solid #668eae; border-radius: 9px; color: #deefff; text-decoration: none; background: #194262; }
.about-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.about-details code {
  user-select: all;
}
.about-message {
  margin: 12px 0;
}
</style>
