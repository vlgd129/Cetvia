const { contextBridge, ipcRenderer } = require('electron')

const chatOrigin = 'http://127.0.0.1:3335'
if (location.href === chatOrigin + '/chat/desktop') {
  contextBridge.exposeInMainWorld('cetviaChatStar', id => {
    if (typeof id === 'string' && id && id.length <= 512) ipcRenderer.send('cetvia:desktopChatStar', id)
  })
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== chatOrigin || event.data?.type !== 'cetvia:chat-status') return
    const { connectionText, connectionTone, deliveryText, deliveryTone } = event.data
    if (typeof connectionText !== 'string' || connectionText.length > 256 ||
        typeof deliveryText !== 'string' || deliveryText.length > 256 ||
        !['online', 'pending', 'offline'].includes(connectionTone) ||
        !['delivered', 'thinking', 'down', ''].includes(deliveryTone)) return
    ipcRenderer.send('cetvia:desktopChatStatus', { connectionText, connectionTone, deliveryText, deliveryTone })
  })
}
