const labels = {
  starting: '启动中',
  running: '运行中',
  stopped: '已停止',
}

function createCetviaTray({ Tray, Menu, icon, showWindow, quit }) {
  const tray = new Tray(icon)
  let current

  function update({ status }) {
    if (!Object.hasOwn(labels, status) || status === current) return
    current = status
    const label = 'Cetvia · ' + labels[status]
    tray.setToolTip(label)
    tray.setContextMenu(Menu.buildFromTemplate([
      { label, enabled: false },
      { type: 'separator' },
      { label: '显示 Cetvia', click: showWindow },
      { label: '退出 Cetvia', click: quit },
    ]))
  }

  tray.on('click', showWindow)
  update({ status: 'stopped' })
  return { update, destroy: () => tray.destroy() }
}

module.exports = { createCetviaTray }
