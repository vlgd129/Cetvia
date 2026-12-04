<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import CetviaProfileAvatar from '@/components/CetviaProfileAvatar.vue'
import { useRoute, useRouter } from 'vue-router'
import { connectionReason, useAuthStore } from '@/stores/auth'
import { cetvia } from '@/cetvia'

const auth = useAuthStore()
const router = useRouter()
const route = useRoute()

const token = ref('')
const address = ref('')
const error = ref('')
const busy = ref(false)
const automatic = computed(() => !auth.initialized || auth.initializing)

onMounted(async () => {
  await auth.initialize()
  if (auth.loginOrigin) address.value = auth.loginOrigin
  if (auth.loggedIn) {
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/status'
    void router.push(redirect)
  } else error.value = auth.loginReason || '请手动填写访问令牌。'
})

async function submit() {
  const val = token.value.trim()
  if (!val) {
    error.value = '请输入访问令牌'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await auth.login(address.value, val, { persist: !cetvia?.rememberConsoleAccess })
    const saved = await cetvia?.rememberConsoleAccess?.({ origin: address.value, token: val })
    if (cetvia?.rememberConsoleAccess && !saved?.ok) {
      error.value = saved?.reason || '已连接，但无法把令牌保存在 Cetvia local 目录。'
      token.value = ''
      return
    }
    token.value = ''
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/status'
    void router.push(redirect)
  } catch (err) {
    error.value = connectionReason(err)
    token.value = ''
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="login-wrap">
    <div class="login-card">
      <CetviaProfileAvatar class="logo" />
      <h2>Cetvia</h2>
      <p class="sub">连接本机桥接以打开控制台</p>
      <p v-if="automatic" class="sub" role="status">正在读取本机桥接令牌并自动连接…</p>
      <template v-else>
      <input
        v-model="address"
        type="url"
        aria-label="控制台桥接地址"
        placeholder="http://127.0.0.1:3100"
        autocomplete="off"
        :disabled="busy"
        @keydown.enter="submit"
      />
      <input
        v-model="token"
        type="password"
        aria-label="访问令牌"
        placeholder="访问令牌"
        autocomplete="current-password"
        :aria-describedby="error ? 'login-error' : undefined"
        :disabled="busy"
        @keydown.enter="submit"
      />
      <button class="login-btn" type="button" :disabled="busy" @click="submit">
        {{ busy ? '验证中…' : '连接' }}
      </button>
      <p v-if="error" id="login-error" class="login-err" role="status">{{ error }}</p>
      <p v-if="!automatic" class="sub">手动填写的令牌验证后会保存在 Cetvia 本机 local 目录。</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.login-wrap {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  /* 透明：登录页也看得到背后的实时海洋 */
  background: transparent;
  padding: 60px 20px;
  z-index: 2;
}
.login-card {
  width: 380px;
  max-width: calc(100vw - 40px);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  border: 1px solid var(--wc-line);
  border-radius: 16px;
  box-shadow: var(--wc-shadow-pop);
  padding: 36px 32px 30px;
  text-align: center;
}
.logo {
  width: 62px;
  height: 62px;
  margin: 0 auto 14px;
  border-radius: 16px;
  object-fit: cover;
  display: block;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
h2 {
  margin: 0 0 4px;
  font-size: 20px;
  letter-spacing: 1px;
  color: var(--wc-ink);
}
.sub {
  margin: 0 0 22px;
  font-size: 12.5px;
  color: var(--wc-muted);
}
input {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid rgba(160, 200, 245, 0.30);
  border-radius: 9px;
  background: rgba(12, 36, 60, 0.85);
  font: 13px "Segoe UI", "Microsoft YaHei", sans-serif;
  color: var(--wc-ink);
  text-align: center;
}
input:focus {
  outline: 2px solid #c9d8ea;
  border-color: #b9cbe0;
}
input + input { margin-top: 8px; }
.login-btn {
  width: 100%;
  margin-top: 12px;
  padding: 10px 0;
  border: 0;
  border-radius: 9px;
  background: linear-gradient(180deg, #7ba5da, var(--wc-accent));
  color: #fff;
  font-size: 14px;
  cursor: pointer;
  font-family: inherit;
}
.login-btn:hover {
  filter: brightness(1.05);
}
.login-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.login-err {
  margin: 12px 0 0;
  font-size: 12.5px;
  color: var(--wc-danger);
}
</style>
