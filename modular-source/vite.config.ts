import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// 桌面壳最终以 file:// 打开：base 用 './'，路由用 hash 模式（见 src/router）。
// dev 端口固定 5173（验收脚本依赖）。
export default defineConfig({
  base: './',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // WATCH_POLL_V1：Windows 下 vite 原生 watcher 会在文件被重写时 EBUSY 崩溃
    // （子代理写文件时实测崩过一次），改轮询监听。
    watch: {
      usePolling: true,
      interval: 300,
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.spec.ts'],
    testTransformMode: { web: ['**/module-registry.spec.ts'] },
  },
})
