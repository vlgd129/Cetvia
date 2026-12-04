<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { usePanelRefresh } from '@/api/panelReads'
import { apiClient } from '@/api/client'

/**
 * 阿枢（只读）。
 * 旧版侧栏「阿枢星图」是 window.open('/ashu?token=…') 新窗口；这里按本工程约定改成
 * **页面内嵌 iframe**：#/ashu 路由自己就是这一页，iframe 里再装桥接的 /ashu 视图。
 * src 与链接都由 ApiClient.buildUrl() 拼（自动带 ?token=，不写死、不自己读 localStorage）。
 * 桥接的 CSP 里 frame-ancestors 白名单已含 127.0.0.1:5173，所以能嵌。
 */

/** 改成 +1 时让 iframe 重挂一次（刷新按钮） */
const reloadKey = ref(0)
const route = useRoute()

// iframe / 新窗口没法带请求头，必须把 token 拼回查询串（TOKEN_IFRAME_V1）
const hasToken = computed(() => apiClient.baseUrl.length > 0 && apiClient.token.length > 0)
const frameUrl = computed(() => hasToken.value ? apiClient.buildAuthedUrl('/ashu') : '')

function reload() {
  reloadKey.value += 1
}
usePanelRefresh(() => { if (route.path === '/ashu') reload() })
</script>

<template>
  <div class="ashu">
    <div class="frame-bar">
      <span class="muted">阿枢 · 电脑这边那个自己 · 只读</span>
      <div class="acts">
        <button type="button" class="btn" @click="reload">刷新</button>
        <a class="btn" :href="frameUrl" target="_blank" rel="noopener">新窗口打开</a>
      </div>
    </div>

    <div v-if="!hasToken" class="degrade">
      还没有访问令牌：先在「登录」页输入令牌，阿枢的图才能加载。
    </div>

    <div class="frame-wrap">
      <iframe
        v-if="hasToken"
        :key="reloadKey"
        class="ashu-frame"
        :src="frameUrl"
        title="阿枢"
        referrerpolicy="no-referrer"
      ></iframe>
    </div>

    <p class="note">
      只读：这里只能看阿枢的经验与判断（ashu_memory），不能改。加载慢一两秒是正常的；
      要更大的画面点「新窗口打开」。
    </p>
  </div>
</template>

<style scoped>
.frame-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 10px;
  font-size: 12px;
}
.acts {
  display: flex;
  gap: 8px;
  align-items: center;
}
.frame-wrap {
  /* 占满内容区：视口减去顶栏 + 上下内边距 + 工具条；窄屏给一个下限 */
  height: max(520px, calc(100vh - 250px));
  border: 1px solid rgba(160, 200, 245, 0.3);
  border-radius: var(--wc-radius-lg);
  overflow: hidden;
  background: #04060c;
  box-shadow: var(--wc-shadow);
}
.ashu-frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.note {
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--wc-muted-2);
}
.muted {
  color: var(--wc-muted-2);
}
.degrade {
  margin: 0 0 10px;
  padding: 8px 14px;
  font-size: 12px;
  color: var(--wc-warn);
  background: rgba(231, 163, 62, 0.14);
  border: 1px solid rgba(231, 163, 62, 0.38);
  border-radius: var(--wc-radius-md);
}
.btn {
  border: 1px solid rgba(160, 200, 245, 0.38);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  color: #d3e5f7;
  padding: 6px 14px;
  border-radius: 9px;
  font-size: 12.5px;
  cursor: pointer;
  font-family: inherit;
  text-decoration: none;
  display: inline-block;
  transition: filter 0.12s, background 0.12s;
}
.btn:hover {
  background: var(--wc-warm);
}
</style>
