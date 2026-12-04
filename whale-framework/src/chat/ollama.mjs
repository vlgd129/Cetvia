const DEFAULT_URL = 'http://127.0.0.1:11434';
const STATUS_TIMEOUT_MS = 2500;
const MAX_RECORD_LENGTH = 1024 * 1024;

class OllamaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OllamaError';
  }
}

function localOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new OllamaError('Ollama 地址格式不正确。');
  }
  const allowedHosts = ['127.0.0.1', '[::1]', 'localhost'];
  if (url.protocol !== 'http:' || !allowedHosts.includes(url.hostname) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new OllamaError('Ollama 地址必须是本机 HTTP 地址。');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.origin;
}

function localModelName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/:local$/i, '') : '';
  const validName = /^(?:[a-z0-9._-]+\/)*[a-z0-9._-]+(?::[a-z0-9._-]+)?$/i;
  const cloudModel = /(?:^|[:_-])cloud(?=:|$)/i;
  if (name.length > 255 || !validName.test(name) || cloudModel.test(name)) {
    throw new OllamaError('请选择有效的本地 Ollama 聊天模型。');
  }
  return name;
}

function canonicalName(value) {
  if (typeof value !== 'string') return '';
  const name = value.toLowerCase().replace(/^registry\.ollama\.ai\//, '').replace(/^library\//, '');
  return name.includes(':') ? name : `${name}:latest`;
}

function usesRemoteModel(record) {
  return Boolean(record?.remote_host || record?.remote_model);
}

function parseRecord(line) {
  if (line.length > MAX_RECORD_LENGTH) throw new OllamaError('Ollama 返回的聊天数据过长。');
  try {
    const record = JSON.parse(line);
    if (record && typeof record === 'object' && !Array.isArray(record)) return record;
  } catch {
    // Keep model output out of errors, since it can contain conversation text.
  }
  throw new OllamaError('Ollama 返回了无效的聊天数据。');
}

async function* records(body, signal) {
  let pending = '';
  for await (const chunk of body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))) {
    signal.throwIfAborted();
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (line.trim()) yield parseRecord(line);
    }
    if (pending.length > MAX_RECORD_LENGTH) throw new OllamaError('Ollama 返回的聊天数据过长。');
  }
  if (pending.trim()) yield parseRecord(pending);
}

export class OllamaChat {
  #origin;
  #name;
  #localName;
  #fetch;
  #timeoutMs;

  constructor({ url = DEFAULT_URL, model, fetchImpl = globalThis.fetch, timeoutMs = 300000 } = {}) {
    this.#origin = localOrigin(url);
    this.#name = localModelName(model);
    this.#localName = `${this.#name}:local`;
    if (typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600000) {
      throw new OllamaError('Ollama 客户端配置不正确。');
    }
    this.#fetch = fetchImpl;
    this.#timeoutMs = timeoutMs;
  }

  async #request(path, { signal, data } = {}) {
    signal?.throwIfAborted();
    const options = { signal, redirect: 'error' };
    if (data !== undefined) {
      options.method = 'POST';
      options.headers = { 'content-type': 'application/json' };
      options.body = JSON.stringify(data);
    }
    const response = await this.#fetch(this.#origin + path, options);
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new OllamaError(`Ollama 请求失败（HTTP ${response.status}）。`);
    }
    return response;
  }

  async #checkModel(signal) {
    const list = await (await this.#request('/api/tags', { signal })).json();
    const name = canonicalName(this.#name);
    const entry = Array.isArray(list?.models) && list.models.find(model =>
      canonicalName(model?.model ?? model?.name) === name);
    if (!entry || usesRemoteModel(entry)) throw new OllamaError('找不到已安装的本地 Ollama 聊天模型。');

    // The explicit local selector prevents a remote alias from receiving the prompt.
    const details = await (await this.#request('/api/show', {
      signal,
      data: { model: this.#localName }
    })).json();
    if (usesRemoteModel(details) || !Array.isArray(details?.capabilities) ||
      !details.capabilities.includes('completion')) {
      throw new OllamaError('这个 Ollama 模型无法在本机生成聊天回复。');
    }
    return details;
  }

  async status() {
    try {
      await this.#checkModel(AbortSignal.timeout(STATUS_TIMEOUT_MS));
      return { name: this.#name, ready: true };
    } catch {
      return { name: this.#name, ready: false };
    }
  }

  async *stream({ messages, signal }) {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const checkSignal = AbortSignal.any([requestSignal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]);
      const details = await this.#checkModel(checkSignal);
      const data = {
        model: this.#localName,
        messages,
        stream: true,
        options: { num_ctx: 8192, num_predict: 500 }
      };
      if (details.capabilities.includes('thinking')) data.think = false;
      const response = await this.#request('/api/chat', { signal: requestSignal, data });
      if (!response.body) throw new OllamaError('Ollama 没有返回聊天数据。');

      let hasText = false;
      for await (const record of records(response.body, requestSignal)) {
        if (record.error || usesRemoteModel(record)) {
          throw new OllamaError('本地 Ollama 模型未能完成回复。');
        }
        const content = record.message?.content;
        if (typeof content === 'string' && content !== '') {
          hasText ||= Boolean(content.trim());
          yield content;
        }
        if (record.done === true) {
          if (!hasText) throw new OllamaError('本地 Ollama 模型没有生成回复。');
          return;
        }
      }
      throw new OllamaError('本地 Ollama 模型的回复提前中断。');
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (timeout.aborted) throw new OllamaError('等待本地 Ollama 模型回复超时，请再试一次。');
      if (error instanceof OllamaError) throw error;
      throw new OllamaError('无法连接本地 Ollama 或读取模型回复。');
    }
  }
}
