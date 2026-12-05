// This function runs inside the sandboxed star chart. Its parent owns navigation
// and shows the confirmation editor. The chart never gets a write endpoint.
export function installMemoryActions() {
  let mode, parentOrigin, active;
  function draw() {
    if (!active) return;
    const { host, memory } = active;
    host.textContent = '';
    if (!mode || !memory || !host.isConnected) return;
    const add = (action, label) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jump';
      button.textContent = label;
      button.onclick = () => {
        const message = { type: 'cetvia:memory-action', action, id: String(memory.id) };
        if (mode === 'bridge' && action === 'chat') message.content = memory.content;
        window.parent.postMessage(message, parentOrigin);
      };
      host.append(button);
    };
    if (mode === 'local' || !memory.hasMoreContent) add('chat', '聊聊这段记忆');
    if (memory.hasOrigin) add('origin', '查看当时的对话');
    if (mode === 'local') add('edit', '更正记忆');
  }
  function configure(event) {
    if (window.parent === window || event.source !== window.parent || event.data?.type !== 'cetvia:memory-actions' ||
        !['file://', 'null', 'http://127.0.0.1:5173', 'http://localhost:5173'].includes(event.origin)) return;
    mode = ['local', 'bridge'].includes(event.data.mode) ? event.data.mode : null;
    parentOrigin = ['file://', 'null'].includes(event.origin) ? '*' : event.origin;
    draw();
  }
  return { configure, show(host, memory) { active = { host, memory }; draw(); } };
}
