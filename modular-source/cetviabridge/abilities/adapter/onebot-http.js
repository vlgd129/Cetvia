// Transport boundary only. Parsing, permissions, queues and retries stay with
// existing callers during the first migration step.
export function createOneBotHttpTransport({ getConfig, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  if (typeof getConfig !== 'function' || typeof fetchImpl !== 'function') throw new TypeError('需要配置读取函数与 HTTP 实现');
  return Object.freeze({
    postRaw(action, params = {}, { timeoutMs = 15000, httpUrl, token } = {}) {
      if (typeof action !== 'string' || !/^[a-zA-Z0-9_]+$/.test(action)) throw new TypeError('无效的 OneBot 动作名');
      const cfg = httpUrl === undefined || token === undefined ? getConfig() ?? {} : {};
      const base = httpUrl ?? String(cfg.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
      const accessToken = token ?? cfg.accessToken;
      return fetchImpl(`${base}/${action}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {})
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs)
      });
    }
  });
}
