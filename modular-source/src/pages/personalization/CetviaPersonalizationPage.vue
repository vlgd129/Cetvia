<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue'
import { cetvia, type CetviaProfileSave } from '@/cetvia'
import { useProfileStore, validBirthday } from '@/stores/profile'
import CetviaProfileAvatar from '@/components/CetviaProfileAvatar.vue'
import AvatarCropper, { type AvatarCrop } from './AvatarCropper.vue'
import defaultAvatar from '/avatar-default.png'
import { usePanelRefresh } from '@/api/panelReads'

const profile = useProfileStore()
const name = ref(''), subtitle = ref(''), birthday = ref('')
const avatarDataUrl = ref<string | null | undefined>(undefined)
type CropSource = { src: string; initialCrop?: AvatarCrop }
const cropSource = shallowRef<CropSource | null>(null)
let draftCrop: CropSource | null = null
let cropTrigger: HTMLElement | null = null
let pickerGeneration = 0
const notice = ref(''), error = ref(''), picking = ref(false)
const edited = ref(false)
let baselineRevision = ''
function apply() {
  name.value = profile.profile.name; subtitle.value = profile.profile.subtitle; birthday.value = profile.profile.birthday
  avatarDataUrl.value = undefined; edited.value = false
  draftCrop = null
  baselineRevision = profile.revision
}
watch(() => profile.revision, () => { if (!edited.value) apply() }, { immediate: true })
void profile.refresh().then(() => { if (!edited.value) apply() })
usePanelRefresh(() => { void profile.refresh(true).then(() => { if (!edited.value) apply() }) })
const customAvatar = computed(() => avatarDataUrl.value === undefined ? profile.avatarUrl : avatarDataUrl.value)
const preview = computed(() => customAvatar.value ?? defaultAvatar)
function markEdited() { edited.value = true; notice.value = ''; error.value = '' }
async function pick(event: MouseEvent) {
  if (!cetvia?.profilePickAvatar || profile.busy || picking.value || cropSource.value) return
  const generation = ++pickerGeneration
  const trigger = event.currentTarget as HTMLElement
  picking.value = true; error.value = ''
  try {
    const result = await cetvia.profilePickAvatar()
    if (generation !== pickerGeneration || result.canceled || result.cancelled) return
    if (!result.ok || !result.avatarDataUrl) throw new Error(result.error || result.reason || '未能读取图片，请换一张本地图片。')
    cropTrigger = trigger
    cropSource.value = { src: result.avatarDataUrl }
  } catch (e) {
    if (generation === pickerGeneration) error.value = e instanceof Error ? e.message : '选择头像失败。'
  } finally {
    if (generation === pickerGeneration) picking.value = false
  }
}
function editAvatar(event: MouseEvent) {
  if (!customAvatar.value || picking.value || profile.busy || cropSource.value) return
  cropTrigger = event.currentTarget as HTMLElement
  cropSource.value = draftCrop ?? { src: customAvatar.value }
}
function closeCrop() {
  const trigger = cropTrigger
  cropTrigger = null
  cropSource.value = null
  void nextTick(() => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }) })
}
function acceptCrop(dataUrl: string, crop: AvatarCrop) {
  if (!cropSource.value) return
  draftCrop = { src: cropSource.value.src, initialCrop: crop }
  avatarDataUrl.value = dataUrl
  markEdited()
  closeCrop()
}
function leavePage() {
  pickerGeneration++
  picking.value = false
  cropSource.value = null
  cropTrigger = null
}
onDeactivated(leavePage)
onBeforeUnmount(leavePage)
function clearAvatar() {
  draftCrop = null
  avatarDataUrl.value = null
  markEdited()
}
async function save() {
  if (profile.busy || picking.value || cropSource.value) return
  error.value = ''; notice.value = ''
  if (!validBirthday(birthday.value.trim())) { error.value = '生日请填写有效日期，例如 06-18 或 2026-06-18。'; return }
  const input: CetviaProfileSave = { name: name.value.trim(), subtitle: subtitle.value.trim(), birthday: birthday.value.trim() }
  if (baselineRevision) input.revision = baselineRevision
  if (avatarDataUrl.value !== undefined) input.avatarDataUrl = avatarDataUrl.value
  try { await profile.save(input); apply(); notice.value = '已保存。主窗口与聊天页会同步更新，无需重启。' }
  catch (e) { error.value = e instanceof Error ? e.message : '保存失败，请重试。' }
}
</script>

<template>
  <section class="personalization" data-testid="personalization-page">
    <header><h1>伙伴档案</h1><p>头像、名字与生日，只保存在本机。</p></header>
    <p v-if="profile.error" class="notice bad" role="alert">{{ profile.error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="error" class="notice bad" role="alert">{{ error }}</p>
    <form class="profile-form" @submit.prevent="save">
      <div class="avatar-row">
        <CetviaProfileAvatar :image-src="preview" class="avatar-preview" :label="name.trim() || '伙伴'" />
        <div class="avatar-details">
          <h2>伙伴头像</h2><p>选择图片后可拖动、缩放并裁剪。支持 2 MB 以内的 PNG、JPG 和 WebP。</p>
          <div class="avatar-actions">
            <button type="button" :disabled="picking || profile.busy || !cetvia?.profilePickAvatar" data-testid="profile-pick-avatar" @click="pick">{{ picking ? '正在读取…' : '上传图片' }}</button>
            <button v-if="customAvatar" type="button" :disabled="picking || profile.busy" data-testid="profile-crop-avatar" @click="editAvatar">裁剪当前头像</button>
            <button type="button" :disabled="picking || profile.busy" @click="clearAvatar">恢复默认</button>
          </div>
        </div>
      </div>
      <div class="fields">
        <label for="profile-name">显示名<input id="profile-name" v-model="name" maxlength="80" placeholder="伙伴" autocomplete="off" data-testid="profile-name" @input="markEdited" /><small>留空时，所有界面统一显示「伙伴」。</small></label>
        <label for="profile-subtitle">副标题<span class="optional">可选</span><input id="profile-subtitle" v-model="subtitle" maxlength="160" placeholder="用一句话介绍你的伙伴" autocomplete="off" data-testid="profile-subtitle" @input="markEdited" /></label>
        <label for="profile-birthday">生日<span class="optional">可选</span><input id="profile-birthday" v-model="birthday" maxlength="10" placeholder="MM-DD 或 YYYY-MM-DD" autocomplete="off" inputmode="numeric" data-testid="profile-birthday-input" @input="markEdited" /><small>例如 06-18 或 2026-06-18；留空时不显示生日。</small></label>
      </div>
      <footer><button class="primary" type="submit" :disabled="profile.busy || picking || !cetvia?.profileSave" data-testid="profile-save">{{ profile.busy ? '正在保存…' : '保存设置' }}</button></footer>
    </form>
    <AvatarCropper v-if="cropSource" :src="cropSource.src" :initial-crop="cropSource.initialCrop" @apply="acceptCrop" @cancel="closeCrop" />
  </section>
</template>

<style scoped>
.personalization {
  --profile-space: clamp(16px, 3.7cqi, 30px);
  max-width: 860px;
  min-width: 0;
  margin: 0 auto;
  color: var(--wc-ink);
  container-type: inline-size;
}

header {
  margin: 2px 0 20px;
  text-shadow: 0 1px 8px rgb(2 13 23 / .76);
}

h1, h2 {
  margin: 0;
  color: var(--wc-ink);
  font-weight: 650;
  line-height: 1.25;
}

h1 { font: 600 clamp(29px, 4.5cqi, 41px)/1.23 var(--wc-display); }
h2 { font-size: var(--wc-font-xl); }
header p { margin: 8px 0 0; color: var(--wc-ink-2); font-size: var(--wc-font-md); line-height: 1.65; }

.profile-form {
  overflow: hidden;
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  background: linear-gradient(rgb(5 19 34 / .14), rgb(5 19 34 / .31)), var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  box-shadow: var(--wc-shadow);
}

html[data-surface-mode='transparent'] .profile-form {
  background: transparent;
  text-shadow: 0 1px 4px rgb(1 10 18 / .9), 0 1px 12px rgb(1 10 18 / .65);
}

.avatar-row {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: clamp(15px, 3.25cqi, 26px);
  align-items: center;
  padding: var(--profile-space);
  border-bottom: 1px solid var(--wc-line);
}
.avatar-row::before { content: ''; position: absolute; z-index: -1; inset: 0; background: linear-gradient(100deg, rgb(9 23 30 / .88) 20%, rgb(9 23 30 / .62) 54%, transparent), url('../../../cetviabridge/starmap/deep-sky.webp') right 43% / cover; }
html[data-surface-mode='transparent'] .avatar-row::before { display: none; }

.avatar-preview {
  width: clamp(58px, 11.5cqi, 88px);
  height: clamp(58px, 11.5cqi, 88px);
  border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg);
  background-color: color-mix(in srgb, var(--wc-bg) 82%, var(--wc-accent));
}

.avatar-row p { margin: 5px 0 13px; color: var(--wc-ink-2); font-size: var(--wc-font-sm); line-height: 1.55; }
.avatar-actions { display: flex; flex-wrap: wrap; gap: 8px; }

.fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: clamp(16px, 3cqi, 23px);
  padding: var(--profile-space);
}

.fields label {
  position: relative;
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 8px;
  color: var(--wc-ink);
  font-size: var(--wc-font-md);
}

.fields label:first-child { grid-column: 1 / -1; }

.fields input {
  min-width: 0;
  min-height: 41px;
  padding: 9px 12px;
  border: 1px solid color-mix(in srgb, var(--wc-ink-2) 31%, transparent);
  border-radius: var(--wc-radius-sm);
  background: color-mix(in srgb, var(--wc-bg) 85%, var(--wc-accent));
  color: var(--wc-ink);
  font: inherit;
}

.fields input::placeholder { color: var(--wc-muted); opacity: 1; }
.fields small, .optional { color: var(--wc-ink-2); font-size: var(--wc-font-xs); line-height: 1.55; }
.optional { position: absolute; right: 0; top: 0; }

.profile-form footer {
  padding: 14px var(--profile-space);
  display: flex;
  justify-content: flex-end;
  border-top: 1px solid var(--wc-line);
  background: rgb(5 19 34 / .20);
}

html[data-surface-mode='transparent'] .profile-form footer { background: transparent; }

button {
  min-height: 35px;
  padding: 7px 12px;
  background: color-mix(in srgb, var(--wc-bg) 72%, var(--wc-accent));
  color: var(--wc-ink);
  border: 1px solid color-mix(in srgb, var(--wc-ink-2) 35%, transparent);
  border-radius: var(--wc-radius-sm);
  cursor: pointer;
  font: inherit;
  font-size: var(--wc-font-sm);
}

button:hover:not(:disabled) { background: color-mix(in srgb, var(--wc-bg) 57%, var(--wc-accent)); }
button:disabled { opacity: .58; cursor: default; }
button:focus-visible, .fields input:focus-visible { outline: 2px solid var(--wc-ink-2); outline-offset: 3px; }

button.primary {
  min-height: 38px;
  min-width: 105px;
  padding-inline: 16px;
  background: var(--wc-accent-2);
  border-color: color-mix(in srgb, var(--wc-ink) 55%, var(--wc-accent));
  color: #08182b;
  font-weight: 650;
}

button.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--wc-accent-2) 72%, var(--wc-ink)); }

.notice {
  margin: 0 0 13px;
  padding: 11px 14px;
  background: rgb(13 50 63 / .92);
  border: 1px solid rgb(141 216 203 / .40);
  border-radius: var(--wc-radius-sm);
  color: var(--wc-ink);
  font-size: var(--wc-font-md);
  line-height: 1.55;
}

.notice.bad { background: rgb(67 34 49 / .95); border-color: rgb(236 154 167 / .44); color: #ffe1e5; }

@container (max-width: 495px) {
  .fields { grid-template-columns: minmax(0, 1fr); }
}

@container (max-width: 315px) {
  .avatar-row { align-items: start; }
  .avatar-actions button { flex: 1 1 100%; }
  .profile-form footer .primary { width: 100%; }
}

@media (prefers-reduced-motion: reduce) {
  .profile-form * { scroll-behavior: auto; }
}
</style>
