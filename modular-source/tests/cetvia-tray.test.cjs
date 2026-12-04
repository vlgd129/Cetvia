const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { createCetviaTray } = require('../electron/cetvia-tray.cjs')

test('the native tray shows three lifecycle states and supports reopening and quitting', () => {
  let shown = 0
  let quit = 0
  let tray
  class Tray extends EventEmitter {
    constructor(icon) {
      super()
      assert.equal(icon, 'fixture.ico')
      tray = this
    }
    setToolTip(label) { this.tooltip = label }
    setContextMenu(menu) { this.menu = menu }
    destroy() { this.destroyed = true }
  }

  const owner = createCetviaTray({ Tray, Menu: { buildFromTemplate: entries => entries },
    icon: 'fixture.ico', showWindow: () => shown++, quit: () => quit++ })
  assert.equal(tray.tooltip, 'Cetvia · 已停止')
  owner.update({ status: 'starting' })
  assert.equal(tray.menu[0].label, 'Cetvia · 启动中')
  owner.update({ status: 'running' })
  assert.equal(tray.tooltip, 'Cetvia · 运行中')
  assert.equal(tray.menu[0].enabled, false)
  tray.emit('click')
  tray.menu.find(entry => entry.label === '显示 Cetvia').click()
  tray.menu.find(entry => entry.label === '退出 Cetvia').click()
  assert.equal(shown, 2)
  assert.equal(quit, 1)
  owner.update({ status: 'stopped' })
  assert.equal(tray.tooltip, 'Cetvia · 已停止')
  owner.destroy()
  assert.equal(tray.destroyed, true)
})
