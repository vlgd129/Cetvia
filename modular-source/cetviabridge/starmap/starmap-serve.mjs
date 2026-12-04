// Cetvia's loopback-only, read-only star chart. The desktop owns the process;
// the memory service remains the only owner of schema creation and writes.
import http from 'node:http';
import path from 'node:path';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStarmapReader, readStarmapMemory } from './starmap-memory.mjs';
import { openBridgeStarmap } from './bridge-memory.mjs';
import { starmapCatalogParams } from './bridge-catalog.mjs';
import { starmapPageHtml } from './starmap-page.js';
import { starmapStarPageHtml } from './starmap-star-page.js';
import { starmapGalaxyPageHtml } from './starmap-galaxy-page.js';
import { starmapClusterPageHtml } from './starmap-cluster-page.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_LIMIT = 16 * 1024;
const WALLPAPER_LIMIT = 4 * 1024 * 1024;
const FRAME_ANCESTORS = "frame-ancestors 'self' file: http://127.0.0.1:*";
function readLocalWallpaper(dbPath) {
  const file = path.join(path.dirname(dbPath), 'starmap-wallpaper.html');
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > WALLPAPER_LIMIT ||
        path.relative(file, realpathSync.native(file))) return null;
    return readFileSync(file);
  } catch { return null; }
}
function readWallpaperPoster(wallpaper) {
  if (!wallpaper) return null;
  // The packer embeds the original artwork in img#bg. Read only its WebP
  // bytes; none of the wallpaper's markup is inserted into the chart.
  for (const match of wallpaper.toString('utf8').matchAll(/<img\s+[^>]*>/gi)) {
    if (!/\sid\s*=\s*(["'])bg\1/i.test(match[0])) continue;
    const src = /\ssrc\s*=\s*(["'])data:image\/webp;base64,([a-z0-9+/]+=*)\1/i.exec(match[0]);
    if (!src) continue;
    const bytes = Buffer.from(src[2], 'base64');
    if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length) return bytes;
  }
  return null;
}
function profileName(dbPath) {
  const file = path.join(path.dirname(dbPath), 'cetvia-profile.json');
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > PROFILE_LIMIT || path.relative(file, realpathSync.native(file))) return '伙伴';
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const name = typeof raw?.name === 'string' ? raw.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160) : '';
    return name || '伙伴';
  } catch { return '伙伴'; }
}
const htmlText = value => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const scriptString = value => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));

// Only the response's fixed UI labels are adapted. The animation modules and
// all memory API payloads stay byte-for-byte independent of display settings.
function profilePage(html, name) {
  const threeBody = html.includes('function resetThreeBody()');
  const companionKey = 'cetvia:profile-companion';
  return html.split(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)/gi).map(part => {
    if (/^<script\b/i.test(part)) {
      const adapted = part.replace(/(['"])小鲸\1/g, () => scriptString(threeBody ? companionKey : name))
        .replace(/(['"])小鲸 · \1/g, () => scriptString(name + ' · '));
      // Display names may equal "主人" or "电脑"; keep the third body's stable
      // identity distinct so those valid names cannot break its orbit chain.
      return threeBody ? adapted.replace('ctx.fillText(core.name,',
        () => 'ctx.fillText(core.name===' + scriptString(companionKey) + '?' + scriptString(name) + ':core.name,') : adapted;
    }
    return part.replaceAll('小鲸', () => htmlText(name));
  }).join('');
}
const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; " + FRAME_ANCESTORS });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

export async function startStarmapServer({ port = 3336,
  dbPath = path.resolve(here, '../../local/memory.db'), bridgeDbPath, bridgeAccess } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('CETVIA_STARMAP_PORT_INVALID');
  const reader = createStarmapReader(dbPath);
  const workshopWallpaper = readLocalWallpaper(dbPath);
  const workshopPoster = readWallpaperPoster(workshopWallpaper);
  const clusterPage = () => starmapClusterPageHtml({
    workshopWallpaper: Boolean(workshopWallpaper), workshopPoster: Boolean(workshopPoster),
  });
  let external;
  if (bridgeDbPath && typeof bridgeAccess === 'string' && /^[a-f0-9]{48}$/.test(bridgeAccess)) {
    try { external = openBridgeStarmap(bridgeDbPath); } catch { /* Local views still work with an incompatible bridge. */ }
  }
  let actualPort;
  let skyImage;
  const server = http.createServer((req, res) => {
    if (req.headers.host !== '127.0.0.1:' + actualPort) return send(res, 403, { ok: false, error: 'HOST_REFUSED' });
    if (req.method !== 'GET') return send(res, 405, { ok: false, error: 'METHOD_REFUSED' });
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    try {
      if (url.pathname === '/starmap/assets/deep-sky.webp') {
        skyImage ??= readFileSync(path.join(here, 'deep-sky.webp'));
        res.writeHead(200, { 'content-type': 'image/webp', 'content-length': skyImage.length,
          'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
        return res.end(skyImage);
      }
      if (url.pathname === '/starmap/assets/workshop-wallpaper.html' && workshopWallpaper) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': workshopWallpaper.length,
          'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; sandbox allow-scripts; " + FRAME_ANCESTORS });
        return res.end(workshopWallpaper);
      }
      if (url.pathname === '/starmap/assets/workshop-poster' && workshopPoster) {
        res.writeHead(200, { 'content-type': 'image/webp', 'content-length': workshopPoster.length,
          'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(workshopPoster);
      }
      if (url.pathname === '/healthz') return send(res, 200, { ok: true, product: 'CetviaStarmap', port: actualPort, dbPath });
      if (url.pathname.startsWith('/bridge/')) {
        // Separate protected namespace for private external memories. The
        // desktop creates this capability in memory for one owned worker.
        const prefix = '/bridge/' + bridgeAccess + '/';
        const site = req.headers['sec-fetch-site'];
        if (!external || !url.pathname.startsWith(prefix) ||
            (site && !['none', 'same-origin', 'cross-site'].includes(site))) {
          return send(res, 404, { ok: false, error: 'NOT_FOUND' });
        }
        const route = '/' + url.pathname.slice(prefix.length);
        if (route === '/starmap/galaxy') {
          return send(res, 200, profilePage(clusterPage(), profileName(dbPath)), 'text/html; charset=utf-8');
        }
        if (site && site !== 'same-origin') return send(res, 403, { ok: false, error: 'SOURCE_REFUSED' });
        const bridge = external.read();
        if (route === '/api/starmap/view' && url.searchParams.get('catalog') === '1') {
          return send(res, 200, bridge.catalog(starmapCatalogParams(url.searchParams)));
        }
        if (route === '/api/starmap/memory') {
          const memory = bridge.memory(url.searchParams.get('id'));
          return memory ? send(res, 200, { ok: true, memory }) : send(res, 404, { ok: false, error: 'NOT_FOUND' });
        }
        if (route === '/api/starmap/entities') {
          const entity = bridge.entity({ scope: url.searchParams.get('scope') || '', name: url.searchParams.get('name') || '' });
          return send(res, 200, { ok: true, entity });
        }
        return send(res, 404, { ok: false, error: 'NOT_FOUND' });
      }
      if (url.pathname === '/api/starmap/view') {
        if (url.searchParams.get('catalog') === '1') {
          const number = (name, fallback) => {
            const value = url.searchParams.get(name);
            return value === null ? fallback : /^\d+$/.test(value) ? Number(value) : NaN;
          };
          return send(res, 200, { ok: true, ...reader.catalog({
            offset: number('offset', 0), limit: number('limit', 500),
            revision: url.searchParams.get('revision'), q: url.searchParams.get('q') ?? '',
          }) });
        }
        const { entities, ...view } = readStarmapMemory(dbPath);
        return send(res, 200, { ok: true, ...view });
      }
      if (url.pathname === '/api/starmap/memory') {
        const memory = reader.detail(url.searchParams.get('id'));
        return memory ? send(res, 200, { ok: true, memory }) : send(res, 404, { ok: false, error: 'NOT_FOUND' });
      }
      if (url.pathname === '/api/starmap/entities') {
        const entities = reader.entities();
        const name = url.searchParams.get('name');
        const scope = url.searchParams.get('scope');
        return send(res, 200, name ? { ok: true, entity: entities.find(e => e.name === name && (!scope || e.scope === scope)) || null }
          : { ok: true, entities });
      }
      const pages = { '/starmap': starmapPageHtml, '/starmap/': starmapPageHtml,
        '/starmap/star': starmapStarPageHtml, '/starmap/galaxy': clusterPage,
        '/starmap/galaxy-old': starmapGalaxyPageHtml };
      if (Object.hasOwn(pages, url.pathname)) return send(res, 200,
        profilePage(pages[url.pathname](), profileName(dbPath)), 'text/html; charset=utf-8');
      return send(res, 404, { ok: false, error: 'NOT_FOUND' });
    } catch (error) {
      if (error.code === 'CETVIA_STARMAP_QUERY_INVALID' || error.statusCode === 400) return send(res, 400, { ok: false, error: '星图查询参数无效。' });
      if (error.statusCode === 409) return send(res, 409, { ok: false, error: '记忆正在更新，请稍后重试。' });
      return send(res, 503, { ok: false, error: '本机记忆暂时不可读，请稍后重试。' });
    }
  });
  server.once('close', () => { reader.close(); external?.close(); });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  } catch (error) {
    reader.close();external?.close();
    throw error;
  }
  actualPort = server.address().port;
  return { server, port: actualPort, bridgeReady: Boolean(external), url: 'http://127.0.0.1:' + actualPort + '/starmap/galaxy',
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const argOf = (name, fallback) => {
    const i = process.argv.indexOf('--' + name);
    return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
  };
  try {
    const service = await startStarmapServer({ port: Number(argOf('port', '3336')),
      dbPath: path.resolve(argOf('db', path.resolve(here, '../../local/memory.db'))),
      bridgeDbPath: process.env.CETVIA_STARMAP_BRIDGE_DB, bridgeAccess: process.env.CETVIA_STARMAP_BRIDGE_ACCESS });
    const nonce = process.env.CETVIA_STARMAP_NONCE;
    process.send?.({ type: 'ready', port: service.port, nonce, bridgeReady: service.bridgeReady });
    let closing = false;
    const stop = async () => {
      if (closing) return;
      closing = true;
      await service.close();
      if (process.connected) process.disconnect();
    };
    process.on('message', value => { if (value?.type === 'shutdown' && value.nonce === nonce) void stop(); });
    process.on('disconnect', () => void stop());
    process.on('SIGTERM', () => void stop());
    process.on('SIGINT', () => void stop());
    console.log('[starmap] ready port=' + service.port);
  } catch (error) {
    console.error('[starmap] ' + (error.code || 'CETVIA_STARMAP_START_FAILED'));
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  }
}
