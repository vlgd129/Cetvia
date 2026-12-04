window.__ModuleLoader__.load({
  id: 'cetvia-pairing',
  factory: (require) => {
    const { createElement: h, useEffect, useRef, useState } = require('react');
    const secondary = { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.6, margin: 0 };
    const plainButton = { font: 'inherit', cursor: 'pointer', padding: '7px 14px', borderRadius: 7,
      border: '1px solid var(--dsw-alias-border-l2)', color: 'inherit', background: 'transparent' };
    const allowButton = { ...plainButton, color: 'var(--dsw-alias-label-primary-foreground)',
      background: 'var(--dsw-alias-brand-primary)', borderColor: 'transparent' };

    function PairingSettings() {
      const [view, setView] = useState(null);
      const [notice, setNotice] = useState('');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(true);
      const [selection, setSelection] = useState([]);
      const [editing, setEditing] = useState(false);
      const latest = useRef(0);

      async function load(action) {
        const seq = ++latest.current;
        setBusy(true);
        setNotice('');
        setError('');
        try {
          const options = { cache: 'no-store', credentials: 'same-origin', mode: 'same-origin' };
          if (action) {
            options.method = 'POST';
            options.headers = { 'content-type': 'application/json', 'x-cetvia-pairing': 'settings' };
            const sessionIds = ['approve', 'updateSessions'].includes(action) ? selection : (view.sessionIds || []);
            const scope = sessionIds.length ? 'pairing/status+chat/prompt+chat/poll-v2' : 'pairing/status';
            options.body = JSON.stringify({ action, csrf: view.csrf, id: view.id, fingerprint: view.fingerprint, scope, sessionIds,
              revision: view.revision, catalogVersion: view.catalogVersion });
          }
          const response = await fetch('/api/cetvia-pairing', options);
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw Error(body.error || '请重新打开本机 DSH 设置页，再试一次。');
          if (!action) {
            const check = await fetch('/api/cetvia-pairing', { ...options, method: 'POST',
              headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'check', csrf: body.csrf }) });
            const result = await check.json().catch(() => ({}));
            if (!check.ok || result.settingsReady !== true) throw Error(result.error || '配对插件正在更新，请重新打开设置页。');
          }
          if (seq !== latest.current) return;
          setView(body);
          setSelection(body.sessionIds || []);
          setEditing(false);
          if (action === 'updateSessions') setNotice('已保存授权会话。');
          if (action === 'reconnect') setNotice('已按当前授权重新连接。');
          if (action === 'deny') setNotice('已拒绝本次请求。');
          if (action === 'revoke') setNotice('已撤销此设备的配对。');
        } catch (reason) {
          if (seq !== latest.current) return;
          setError(reason.message);
          setView(null);
        } finally {
          if (seq === latest.current) setBusy(false);
        }
      }

      useEffect(() => { void load(); return () => { latest.current++; }; }, []);
      const button = (label, action, primary = false) => h('button', { type: 'button',
        disabled: busy, style: primary ? allowButton : plainButton, onClick: () => load(action) }, label);
      let summary;
      if (view?.phase === 'approved') summary = view.active ? '本机 Cetvia 已配对。' : '已授权，连接暂时不可用。';
      if (view?.phase === 'pending') summary = '本机 Cetvia 正在请求配对。';
      if (view?.phase === 'waiting') summary = '正在等待 Cetvia 发起配对请求。';
      if (view?.phase === 'expired') summary = '请求已过期。请在 Cetvia 重新发起配对，再刷新此页。';
      const available = view?.sessions || [];
      const authorized = (view?.sessionIds || []).map(id => available.find(session => session.id === id) ||
        { id, label: view?.sessionsError ? '已授权会话' : '已离开当前桥接的会话' });
      const choices = [...available, ...authorized.filter(item => !available.some(session => session.id === item.id))];

      return h('section', { style: { display: 'grid', maxWidth: 650, gap: 14, color: 'var(--dsw-alias-label-primary)' }, 'aria-busy': busy },
        h('h2', { style: { margin: 0, fontSize: 18 } }, 'Cetvia 本机配对'),
        h('p', { style: secondary }, '勾选后，Cetvia 可以向这些小鲸会话发送文字，读取对应回复和回合状态。你可以随时在这里撤销配对。'),
        h('div', { role: 'status' }, busy ? '正在读取…' : [notice, summary].filter(Boolean).join(' ')),
        view?.fingerprint && h('div', { style: { display: 'grid', gap: 5 } },
          h('span', { style: secondary }, '设备公钥指纹（SHA-256）'),
          h('code', { style: { wordBreak: 'break-all', userSelect: 'all' } }, view.fingerprint.match(/.{1,8}/g).join(' '))),
        view?.expiresAt && h('p', { style: secondary }, '请求有效至 ' + new Date(view.expiresAt).toLocaleTimeString('zh-CN')),
        view?.sessionsError && h('p', { role: 'alert' }, view.sessionsError),
        (view?.phase === 'pending' || (view?.phase === 'approved' && editing)) && h('fieldset', { disabled: busy,
          style: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, padding: '8px 12px' } },
          h('legend', null, '选择授权会话'),
          h('p', { style: secondary }, '留空时仅允许检查连接状态。'),
          ...choices.map(item => h('label', { key: item.id, style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0' } },
            h('input', { type: 'checkbox', checked: selection.includes(item.id), onChange: event => {
              const checked = event.target.checked;
              setSelection(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id));
            } }),
            h('span', { style: { overflowWrap: 'anywhere' } }, item.label, ' · ', item.id)))),
        view?.phase === 'approved' && !editing && h('div', { style: secondary },
          authorized.length
            ? h('div', null, h('span', null, '已授权会话'), h('ul', null, ...authorized.map(item => h('li', { key: item.id }, item.label, ' · ', item.id))))
            : '授权范围为检查连接状态。'),
        error && h('div', { role: 'alert' }, error),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
          view?.phase === 'pending' && button('允许配对', 'approve', true),
          view?.phase === 'pending' && button('拒绝本次请求', 'deny'),
          view?.phase === 'approved' && !editing && button('重新连接', 'reconnect'),
          view?.phase === 'approved' && !editing && h('button', { type: 'button', disabled: busy || !!view.sessionsError,
            style: plainButton, onClick: () => setEditing(true) }, '调整授权会话'),
          view?.phase === 'approved' && editing && button('保存授权会话', 'updateSessions', true),
          view?.phase === 'approved' && editing && h('button', { type: 'button', disabled: busy, style: plainButton,
            onClick: () => { setEditing(false); setSelection(view.sessionIds); } }, '取消'),
          view?.phase === 'approved' && !editing && button('撤销配对', 'revoke'),
          button('刷新', undefined)));
    }

    function apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'cetvia-pairing', order: 16, label: () => 'Cetvia 本机配对',
      }, PairingSettings), 'Cetvia 本机配对');
    }
    return { inject: ['slots'], apply };
  },
});
