const element = (id) => document.getElementById(id);
const loginForm = element('login-form');
const tokenInput = element('token');
const unlockButton = element('unlock');
const lockButton = element('lock');
const refreshButton = element('refresh');
const filterInput = element('filter');
const directoryList = element('directory-list');
const directoryButtons = document.querySelectorAll('[data-directory]');
const PAGE_SIZE = 15;
const AUTO_CHECK_MS = 30_000;
const TOKEN_FORMAT = /^[A-Za-z0-9._~-]{16,256}$/;
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const number = new Intl.NumberFormat('zh-CN');
const ERROR_TEXT = {
  AUTH_REQUIRED: '访问令牌无效，请重新验证。',
  ACCOUNT_MISMATCH: '上游账号与网关配置的账号不一致。',
  ACTION_NOT_AVAILABLE: '上游未提供此查询。',
  UPSTREAM_UNAVAILABLE: '上游 QQ 连接暂时不可用。',
  UPSTREAM_TIMEOUT: '上游响应超时，请稍后刷新。',
  UPSTREAM_READ_FAILED: '上游未返回可用数据。',
  REQUEST_LIMIT: '网关正忙，请稍后刷新。',
  CONNECTION_FAILED: '暂时无法连接本机网关，请检查网关是否运行后重试。',
  TIMEOUT: '网关响应超时，请稍后重试。',
};
const VERIFICATION_STATES = {
  verified: '已核验', verifying: '核验中', retrying: '正在重试', disconnected: '未连接',
  'account-mismatch': '账号不一致', closed: '已停止',
};
const REVERSE_ERRORS = {
  BACKPRESSURE: '转发队列超限', GATEWAY_DISCONNECTED: '本机转发连接中断', GATEWAY_NOT_VERIFIED: '等待本机网关核验',
  GATEWAY_UNAVAILABLE: '本机转发连接不可用', TARGET_DISCONNECTED: '接收端连接中断', TARGET_UNAVAILABLE: '接收端不可用',
  TRANSPORT_FAILED: '转发失败', UPSTREAM_CHANGED: '上游连接已变更', UPSTREAM_UNAVAILABLE: '上游未就绪',
};
const INBOX_ERRORS = {
  ACCOUNT_MISMATCH: '账号不一致', INBOX_CLOSE_FAILED: '收件箱关闭失败', INBOX_WRITE_FAILED: '收件箱写入失败',
};
const INBOX_STATES = { active: '记录中', closed: '已停止', failed: '记录失败' };

let credential = '';
let activeRequest;
let autoCheckTimer;
let lastCheck;
let selectedDirectory = 'friends';
let page = 0;
let health;
let qqStatus;
let profile;
let application;
let friends;
let groups;
let failures = {};

function setMessage(id, message) {
  const node = element(id);
  if (node.textContent !== message) node.textContent = message;
  node.hidden = message === '';
}

function showDashboard(visible) {
  element('login').hidden = visible;
  element('dashboard').hidden = !visible;
  lockButton.hidden = !visible;
}

function requestError(code) {
  return Object.assign(new Error(ERROR_TEXT[code] || '暂时无法读取网关数据，请稍后刷新。'), { code });
}

async function readEndpoint(route, token, signal) {
  const timeout = AbortSignal.timeout(9000);
  try {
    const response = await fetch(route, {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.any([signal, timeout]),
    });
    if (response.status === 401) throw requestError('AUTH_REQUIRED');
    const envelope = await response.json().catch(() => {
      if (timeout.aborted) throw requestError('TIMEOUT');
      return null;
    });
    if (!response.ok || envelope?.status !== 'ok' || envelope.retcode !== 0) {
      throw requestError(Object.hasOwn(ERROR_TEXT, envelope?.message) ? envelope.message : '');
    }
    return envelope.data;
  } catch (error) {
    if (signal.aborted || error.code !== undefined) throw error;
    throw requestError(timeout.aborted ? 'TIMEOUT' : 'CONNECTION_FAILED');
  }
}

function renderControls() {
  const busy = activeRequest !== undefined;
  unlockButton.disabled = busy;
  tokenInput.disabled = busy;
  unlockButton.textContent = busy ? '正在验证…' : '验证并查看';
  refreshButton.disabled = busy;
  const localStatus = failures.local ? '本机网关检查失败' : health ? '本机网关可访问' :
    busy ? '正在检查本机网关' : '等待连接本机网关';
  setMessage('local-status', localStatus);
  element('last-check').textContent = lastCheck ? '最近响应 ' + clock.format(lastCheck) : '';
  element('auto-status').textContent = credential && !document.hidden ?
    '每 30 秒自动检查连接' : '自动检查已暂停';
}

function renderMetric(key, label, detail, tone = '') {
  const value = element(key + '-value');
  value.textContent = label;
  value.dataset.tone = tone;
  element(key + '-detail').textContent = detail;
}

function renderStatus() {
  const pending = activeRequest ? '检查中' : '未确认';
  if (health?.upstreamConnected === true) {
    renderMetric('upstream', '已连接', 'OneBot 连接已建立', 'good');
  } else if (health?.upstreamConnected === false) {
    renderMetric('upstream', '未连接', '等待上游服务恢复', 'warn');
  } else {
    renderMetric('upstream', pending, 'OneBot 连接');
  }

  if (application) {
    renderMetric('application', application.name, application.versions || '版本未报告', 'good');
  } else {
    renderMetric('application', pending, failures.application?.message || '应用与协议版本');
  }

  if (qqStatus?.online === true && qqStatus.good !== false) {
    renderMetric('online', '在线', 'QQ 已报告在线', 'good');
  } else if (qqStatus?.online === true) {
    renderMetric('online', '在线异常', 'QQ 已在线，运行状态异常', 'warn');
  } else if (qqStatus?.online === false) {
    renderMetric('online', '离线', 'QQ 已报告离线', 'warn');
  } else {
    renderMetric('online', pending, failures.status?.message || '等待 QQ 状态');
  }

  const verification = health?.integrations?.verification?.status;
  if (failures.profile?.code === 'ACCOUNT_MISMATCH' || verification === 'account-mismatch') {
    renderMetric('verified', '核验失败', ERROR_TEXT.ACCOUNT_MISMATCH, 'warn');
  } else if (health?.upstreamVerified === true || (health?.upstreamVerified === undefined && profile?.accountId)) {
    renderMetric('verified', '已核验', '与网关配置的 QQ 账号一致', 'good');
  } else if (health?.upstreamVerified === false) {
    renderMetric('verified', verification === 'retrying' ? '正在重试' : '待核验',
      failures.profile?.message || '等待上游账号确认', 'warn');
  } else {
    renderMetric('verified', pending, '等待账号信息');
  }

  if (health?.sendingConfigured === true) {
    renderMetric('sending', '已配置', '切换状态以共享发送账本为准');
  } else if (health) {
    renderMetric('sending', '未配置', '网关仅提供查询', 'good');
  } else {
    renderMetric('sending', pending, '网关发送配置');
  }

  element('account-name').textContent = profile?.nickname || (profile?.accountId ? 'QQ 账号' :
    (activeRequest ? '正在读取' : '暂未读取'));
  setMessage('account-id', profile?.accountId ? 'QQ 号 ' + profile.accountId : '');
  renderOperations();
}

function knownText(values, key) {
  return typeof key === 'string' && Object.hasOwn(values, key) ? values[key] : '';
}

function hasCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function metricCounts(values, fields) {
  return fields.flatMap(([key, label]) => {
    const count = values?.[key];
    return hasCount(count) ? [label + ' ' + number.format(count)] : [];
  });
}

function operationRow(title, status, tone, details) {
  const row = document.createElement('div');
  row.className = 'operations-row';
  const term = document.createElement('dt');
  term.textContent = title;
  const state = document.createElement('dd');
  state.className = 'operations-state';
  state.dataset.tone = tone;
  state.textContent = status;
  row.append(term, state);
  const summary = details.filter(Boolean).join(' · ');
  if (summary) {
    const detail = document.createElement('dd');
    detail.className = 'operations-detail';
    detail.textContent = summary;
    row.append(detail);
  }
  return row;
}

function renderOperations() {
  const panel = element('operations');
  if (!health) {
    panel.hidden = true;
    element('operations-list').replaceChildren();
    setMessage('operations-status', '');
    return;
  }

  const { verification, reverseWebSocket: reverse, httpEventReport: reporter, inbox } = health.integrations ?? {};
  const verificationCode = failures.profile?.code === 'ACCOUNT_MISMATCH' ? 'account-mismatch' : verification?.status;
  const verificationState = knownText(VERIFICATION_STATES, verificationCode);
  const reverseState = reverse?.stopped === true ? '已停止' : reverse?.connected === true ? '已连接' : '未连接';
  const reportState = reporter?.closed === true ? '已停止' : reporter?.inFlight === true ? '正在上报' : '等待事件';
  const inboxState = knownText(INBOX_STATES, inbox?.status);
  const verificationProblem = ['account-mismatch', 'retrying', 'disconnected', 'closed'].includes(verificationCode);
  const reverseProblem = reverse?.connected === false;
  const reportProblem = reporter?.closed === true || ['unknown', 'droppedBackpressure'].some(key =>
    hasCount(reporter?.[key]) && reporter[key] > 0);
  const inboxProblem = inbox?.status === 'failed' || inbox?.status === 'closed' ||
    (hasCount(inbox?.counts?.conflict) && inbox.counts.conflict > 0);
  const hasDetails = [verificationState, reverse, reporter, inboxState].some(Boolean);

  panel.hidden = false;
  setMessage('operations-status', !hasDetails ? '诊断数据暂不可用' :
    verificationProblem || reverseProblem || reportProblem || inboxProblem ? '有异常待查看' : '查看状态与计数');
  const rows = [
    operationRow('账号核验', verificationState || '无数据', verificationProblem ? 'warn' : '', [
      ...metricCounts(verification, [['bufferedEvents', '待核验事件']]),
      ...metricCounts(verification?.counts, [['retries', '重试'], ['droppedEvents', '丢弃']]),
    ]),
    operationRow('反向 WebSocket', reverse ? reverseState : '未配置', reverseProblem ? 'warn' : '', [
      ...metricCounts(reverse, [['attempts', '连接尝试'], ['opened', '连接成功']]),
      knownText(REVERSE_ERRORS, reverse?.lastCode),
    ]),
    operationRow('HTTP 事件上报', reporter ? reportState : '未配置', reportProblem ? 'warn' : '', metricCounts(reporter, [
      ['queued', '排队'], ['reported', '成功'], ['unknown', '结果未确认'], ['droppedBackpressure', '拥塞丢弃'],
    ])),
    operationRow('收件箱记录', inboxState || (inbox ? '无数据' : '未配置'), inboxProblem ? 'warn' : '', [
      ...metricCounts(inbox?.counts, [['inserted', '写入'], ['duplicate', '去重'], ['conflict', '冲突'], ['gaps', '覆盖标记']]),
      knownText(INBOX_ERRORS, inbox?.code),
    ]),
  ];
  element('operations-list').replaceChildren(...rows);
}

function renderDirectoryRow(row, isFriends) {
  const entry = document.createElement('li');
  entry.className = 'directory-row';
  const description = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = isFriends ? row.remark || row.nickname || 'QQ 好友' : row.name || 'QQ 群聊';
  description.append(name);

  const extra = isFriends ? (row.remark && row.nickname && row.remark !== row.nickname ? row.nickname : '') :
    (Number.isSafeInteger(row.memberCount) ? number.format(row.memberCount) + ' 名成员' : '');
  if (extra) {
    const context = document.createElement('p');
    context.textContent = extra;
    description.append(context);
  }

  const id = document.createElement('p');
  id.className = 'directory-id';
  id.textContent = (isFriends ? 'QQ ' + row.userId : '群号 ' + row.groupId);
  entry.append(description, id);
  return entry;
}

function renderDirectory() {
  const isFriends = selectedDirectory === 'friends';
  const data = isFriends ? friends : groups;
  const failure = failures[selectedDirectory];
  const query = filterInput.value.trim().toLocaleLowerCase('zh-CN');
  const matches = (data || []).filter(row => {
    if (!query) return true;
    const fields = isFriends ? [row.nickname, row.remark, row.userId] : [row.name, row.groupId];
    return fields.some(value => typeof value === 'string' && value.toLocaleLowerCase('zh-CN').includes(query));
  });

  element('friend-count').textContent = friends ? number.format(friends.length) : '';
  element('group-count').textContent = groups ? number.format(groups.length) : '';
  filterInput.placeholder = isFriends ? '查找昵称、备注或 QQ 号' : '查找群名或群号';
  filterInput.disabled = !data;
  for (const button of directoryButtons) button.setAttribute('aria-pressed', String(button.dataset.directory === selectedDirectory));

  const pageCount = Math.ceil(matches.length / PAGE_SIZE);
  page = Math.min(page, Math.max(pageCount - 1, 0));
  directoryList.replaceChildren(...matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
    .map(row => renderDirectoryRow(row, isFriends)));
  let emptyText = '';
  if (matches.length === 0) {
    emptyText = failure?.message || (data ? (query ? '没有找到匹配的条目。' : isFriends ? '暂无好友。' : '暂无群聊。') :
      activeRequest ? '正在读取…' : '暂未读取通讯录。');
  }
  setMessage('directory-empty', emptyText);
  element('pagination').hidden = pageCount < 2;
  element('previous').disabled = page <= 0;
  element('next').disabled = page + 1 >= pageCount;
  element('page-label').textContent = pageCount > 0 ? (page + 1) + ' / ' + pageCount : '';
}

function clearDashboardData() {
  health = undefined;
  clearUpstreamData();
}

function clearUpstreamData() {
  qqStatus = undefined;
  profile = undefined;
  application = undefined;
  clearDirectoryData();
  failures = {};
  setMessage('dashboard-error', '');
}

function reportAccountMismatch(error) {
  clearUpstreamData();
  failures.profile = error;
  setMessage('dashboard-error', error.message);
}

function clearDirectoryData() {
  friends = undefined;
  groups = undefined;
}

function scheduleAutoCheck() {
  clearTimeout(autoCheckTimer);
  if (!credential || document.hidden) return;
  autoCheckTimer = setTimeout(() => { void refresh(credential, false); }, AUTO_CHECK_MS);
}

function lock(message = '', focus = true) {
  const request = activeRequest;
  activeRequest = undefined;
  request?.abort();
  credential = '';
  clearTimeout(autoCheckTimer);
  lastCheck = undefined;
  tokenInput.value = '';
  filterInput.value = '';
  selectedDirectory = 'friends';
  page = 0;
  clearDashboardData();
  showDashboard(false);
  setMessage('login-error', message);
  renderStatus();
  renderDirectory();
  renderControls();
  if (focus) tokenInput.focus();
}

function applicationInfo(value) {
  const safe = input => typeof input === 'string' && /^[a-z0-9][a-z0-9 ._+/-]{0,79}$/i.test(input);
  if (!safe(value?.app_name)) throw requestError('UPSTREAM_READ_FAILED');
  const versions = [value.app_version, value.protocol_version]
    .map((version, index) => safe(version) ? (index === 0 ? version : 'OneBot ' + version) : '')
    .filter(Boolean)
    .join(' · ');
  return { name: value.app_name, versions };
}

async function readEndpoints(entries, token, signal) {
  const results = await Promise.allSettled(entries.map(([, route]) => readEndpoint(route, token, signal)));
  if (signal.aborted) return [];
  for (const result of results) {
    if (result.status === 'rejected' && ['AUTH_REQUIRED', 'ACCOUNT_MISMATCH'].includes(result.reason.code)) throw result.reason;
  }
  return results.map((result, index) => [entries[index][0], result]);
}

async function refresh(token, includeDirectory = true) {
  if (!token || activeRequest) return;
  clearTimeout(autoCheckTimer);
  const request = new AbortController();
  activeRequest = request;
  const { signal } = request;
  delete failures.local;
  setMessage('dashboard-error', '');
  setMessage('login-error', '');
  renderControls();
  renderStatus();
  renderDirectory();

  try {
    const nextHealth = await readEndpoint('/healthz', token, signal);
    if (activeRequest !== request) return;
    if (typeof nextHealth?.upstreamConnected !== 'boolean') throw requestError('');
    const firstCheck = credential === '';
    credential = token;
    health = nextHealth;
    lastCheck = new Date();
    profile = undefined;
    qqStatus = undefined;
    application = undefined;
    delete failures.profile;
    delete failures.status;
    delete failures.application;
    showDashboard(true);
    if (firstCheck) element('dashboard-title').focus({ preventScroll: true });
    renderStatus();

    const mismatch = health.integrations?.verification?.status === 'account-mismatch';
    if (health.upstreamConnected && !mismatch) {
      const results = await readEndpoints([
        ['status', '/get_status'],
        ['profile', '/api/qq/profile'],
        ['application', '/get_version_info'],
      ], token, signal);
      if (activeRequest !== request) return;

      for (const [key, result] of results) {
        if (result.status === 'rejected') {
          failures[key] = result.reason;
        } else if (key === 'status') qqStatus = result.value;
        else if (key === 'profile') {
          if (typeof result.value?.accountId === 'string' && /^[1-9]\d{0,31}$/.test(result.value.accountId)) profile = result.value;
          else failures.profile = requestError('UPSTREAM_READ_FAILED');
        } else {
          try { application = applicationInfo(result.value); }
          catch (error) { failures.application = error; }
        }
      }

      if (!profile) {
        clearDirectoryData();
        if (failures.profile) setMessage('dashboard-error', failures.profile.message);
      }
      else {
        const entries = [
          ...((includeDirectory || !friends) ? [['friends', '/api/qq/friends']] : []),
          ...((includeDirectory || !groups) ? [['groups', '/api/qq/groups']] : []),
        ];
        const directoryResults = await readEndpoints(entries, token, signal);
        if (activeRequest !== request) return;
        for (const [key, result] of directoryResults) {
          const id = key === 'friends' ? 'userId' : 'groupId';
          let rows;
          if (result.status === 'rejected') failures[key] = result.reason;
          else if (!Array.isArray(result.value) || !result.value.every(row => typeof row?.[id] === 'string')) {
            failures[key] = requestError('UPSTREAM_READ_FAILED');
          } else {
            rows = result.value;
            delete failures[key];
          }
          if (key === 'friends') friends = rows;
          else groups = rows;
        }
      }
    } else if (mismatch) {
      reportAccountMismatch(requestError('ACCOUNT_MISMATCH'));
    } else {
      clearDirectoryData();
      delete failures.friends;
      delete failures.groups;
      setMessage('dashboard-error', '上游 QQ 暂时不可用。');
    }
  } catch (error) {
    if (activeRequest !== request) return;
    if (error.code === 'AUTH_REQUIRED') {
      lock(error.message);
      return;
    }
    if (error.code === 'ACCOUNT_MISMATCH') {
      reportAccountMismatch(error);
      return;
    }
    clearDashboardData();
    failures.local = error;
    setMessage(credential ? 'dashboard-error' : 'login-error', error.message);
  } finally {
    if (activeRequest === request) {
      activeRequest = undefined;
      renderStatus();
      renderDirectory();
      renderControls();
      scheduleAutoCheck();
    }
  }
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const token = tokenInput.value.trim().replace(/^Bearer[ \t]+/i, '');
  tokenInput.value = '';
  if (!TOKEN_FORMAT.test(token)) {
    setMessage('login-error', '令牌格式有误，请重新粘贴。');
    tokenInput.focus();
    return;
  }
  void refresh(token);
});

refreshButton.addEventListener('click', () => {
  if (credential) void refresh(credential);
});
lockButton.addEventListener('click', () => lock());
window.addEventListener('pagehide', () => lock('', false));
document.addEventListener('visibilitychange', () => {
  clearTimeout(autoCheckTimer);
  renderControls();
  if (credential && !document.hidden) void refresh(credential, false);
});

for (const button of directoryButtons) {
  button.addEventListener('click', () => {
    if (selectedDirectory === button.dataset.directory) return;
    selectedDirectory = button.dataset.directory;
    filterInput.value = '';
    page = 0;
    renderDirectory();
  });
}

filterInput.addEventListener('input', () => {
  page = 0;
  renderDirectory();
});
element('previous').addEventListener('click', () => {
  page--;
  renderDirectory();
});
element('next').addEventListener('click', () => {
  page++;
  renderDirectory();
});
