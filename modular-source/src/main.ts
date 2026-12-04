import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { useAuthStore } from './stores/auth'
import './design/tokens.css'

const app = createApp(App)

app.use(createPinia())
const mountPoint = document.querySelector<HTMLElement>('#app')
if (mountPoint) {
  const startup = document.createElement('div')
  startup.setAttribute('role', 'status')
  startup.textContent = '正在自动连接本机桥接…'
  Object.assign(startup.style, {
    position: 'fixed',
    inset: '0',
    display: 'grid',
    placeItems: 'center',
    color: '#e5f2ff',
    font: '14px/1.7 "Microsoft YaHei", "Segoe UI", sans-serif',
    background: 'linear-gradient(145deg, #0b2743, #143b60 52%, #081d33)',
  })
  mountPoint.replaceChildren(startup)
}
// Finish native credential discovery and verification before the router can trust a saved session.
async function start() {
  try {
    await useAuthStore().initialize()
  } finally {
    app.use(router)
    app.mount('#app')
  }
}
void start()
