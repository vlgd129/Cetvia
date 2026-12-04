const { createReadStream } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { Readable } = require('node:stream')

const wallpaperScheme = 'cetvia-wallpaper'
const policy = [
  "default-src 'none'", "script-src cetvia-wallpaper: 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src cetvia-wallpaper: 'unsafe-inline'", "img-src cetvia-wallpaper: data: blob:",
  "media-src cetvia-wallpaper: data: blob:", "connect-src cetvia-wallpaper:",
  "font-src cetvia-wallpaper: data:", "worker-src cetvia-wallpaper: blob:",
  "base-uri 'none'", "form-action 'none'", 'sandbox allow-scripts',
].join('; ')

// WebGL textures in opaque sandbox frames need an anonymous CORS image load.
// Workshop code never receives the host's DOM, Node APIs or console credentials.
const bridge = `<script>(() => {
  const NativeImage = window.Image;
  window.Image = class extends NativeImage {
    constructor(...args) { super(...args); this.crossOrigin = 'anonymous'; }
  };
  let values = {};
  let delivered = {};
  let lastListener;
  let retryTimer;
  function deliverProperties() {
    const listener = window.wallpaperPropertyListener;
    if (typeof listener?.applyUserProperties !== 'function') return false;
    const changes = Object.create(null);
    for (const [name, value] of Object.entries(values)) {
      if (listener !== lastListener || delivered[name] !== value) changes[name] = { value };
    }
    if (Object.keys(changes).length) listener.applyUserProperties(changes);
    lastListener = listener;
    delivered = values;
    return true;
  }
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.type !== 'cetvia:global-wallpaper') return;
    const {action, x, y, paused} = event.data;
    if (action === 'properties' && event.data.values && typeof event.data.values === 'object') {
      values = event.data.values;
      clearInterval(retryTimer);
      if (!deliverProperties()) {
        // Some projects install their listener after loading assets asynchronously.
        const deadline = Date.now() + 10000;
        retryTimer = setInterval(() => {
          if (deliverProperties() || Date.now() >= deadline) clearInterval(retryTimer);
        }, 200);
      }
    }
    if (action === 'pointer' && Number.isFinite(x) && Number.isFinite(y)) {
      const target = document.elementFromPoint(x, y) || document.body || window;
      const options = {clientX:x,clientY:y,bubbles:true};
      target.dispatchEvent(new PointerEvent('pointermove', options));
      target.dispatchEvent(new MouseEvent('mousemove', options));
    }
    if (action === 'pause' && typeof paused === 'boolean') {
      if (window.__APP__?.engine) window.__APP__.engine[paused ? 'stop' : 'resume']();
      else window.wallpaperPropertyListener?.setPaused?.(paused);
      document.getAnimations().forEach(animation => paused ? animation.pause() : animation.play());
      document.querySelectorAll('video,audio').forEach(media => {
        media.muted = true;
        if (paused) media.pause();
        else if (media.autoplay) void media.play().catch(() => {});
      });
    }
  });
  const enforceMute = event => { const media = event.target; if (media instanceof HTMLMediaElement && !media.muted) media.muted = true; };
  document.addEventListener('play', enforceMute, true);
  document.addEventListener('volumechange', enforceMute, true);
})();</script>`

function videoRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end ? { start, end } : null
}

async function serveWallpaper(request, store) {
  const headers = new Headers({
    'access-control-allow-origin': '*',
    'cross-origin-resource-policy': 'cross-origin',
    'cache-control': 'no-cache',
    'content-security-policy': policy,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers })
  const asset = await store.resolveAsset(request.url)
  if (!asset) return new Response(null, { status: 404, headers })
  headers.set('content-type', asset.mime)

  try {
    if (asset.mime === 'text/html') {
      if (asset.size > 4 * 1024 * 1024) return new Response(null, { status: 413, headers })
      const html = await readFile(asset.path, 'utf8')
      const head = /<head(?:\s[^>]*)?>/i.exec(html)
      const doctype = /^\s*<!doctype[^>]+>/i.exec(html)
      const offset = head ? head.index + head[0].length : (doctype?.[0].length ?? 0)
      const injected = html.slice(0, offset) + bridge + html.slice(offset)
      headers.set('content-type', 'text/html; charset=utf-8')
      return new Response(request.method === 'HEAD' ? null : injected, { headers })
    }
    const requested = request.headers.get('range')
    const streamable = asset.mime.startsWith('video/') || asset.mime.startsWith('audio/')
    if (streamable) headers.set('accept-ranges', 'bytes')
    const range = streamable && requested ? videoRange(requested, asset.size) : null
    if (streamable && requested && !range) {
      headers.set('content-range', 'bytes */' + asset.size)
      return new Response(null, { status: 416, headers })
    }
    if (range) headers.set('content-range', `bytes ${range.start}-${range.end}/${asset.size}`)
    headers.set('content-length', String(range ? range.end - range.start + 1 : asset.size))
    const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(asset.path, range || {}))
    return new Response(body, { status: range ? 206 : 200, headers })
  } catch {
    return new Response(null, { status: 404, headers })
  }
}

module.exports = { serveWallpaper, wallpaperScheme }
