import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [source, output] = process.argv.slice(2);
assert.ok(source && output, 'Pass the Workshop folder and the local starmap-wallpaper.html output path.');
const read = (relative) => readFile(path.join(source, relative), 'utf8');
const index = await read('index.html');
const style = await read('style.css');
const stylesheet = /<link rel="stylesheet" href="style\.css">/;
const scriptTag = /<script src="(js\/[a-z0-9_-]+\.js)"><\/script>/g;
const imageTag = /(<img\b[^>]*?\bsrc=")(assets\/[a-z0-9_-]+\.webp)(")/g;
const imageLiteral = /(['"])(assets\/[a-z0-9_-]+\.webp)\1/g;
assert.match(index, stylesheet);
assert.match(index, /<\/body>/);

const scripts = await Promise.all(Array.from(index.matchAll(scriptTag), async ([, name]) => {
  const script = await read(name);
  assert.doesNotMatch(script, /<\/script\b/i, name);
  return [name, script];
}));
assert.ok(scripts.length);
assert.doesNotMatch(style, /<\/style\b|(?:url\s*\(|@import)/i);

const htmlImages = new Map(Array.from(index.matchAll(imageTag), ([tag, , name]) => {
  const [, id] = /\bid="([a-zA-Z0-9_-]+)"/.exec(tag) ?? [];
  assert.ok(id, name);
  return [name, id];
}));
const scriptImages = new Set(scripts.flatMap(([, script]) =>
  Array.from(script.matchAll(imageLiteral), ([, , name]) => name)));
const images = Object.fromEntries(await Promise.all([...new Set([...htmlImages.keys(), ...scriptImages])].map(async (name) => {
  const bytes = await readFile(path.join(source, name));
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', name);
  return [name, 'data:image/webp;base64,' + bytes.toString('base64')];
})));

const bridge = `<script>
(() => {
  if (window.parent === window) return;
  const type = 'cetvia:wallpaper';
  let paused = new URLSearchParams(window.location.search).get('motion') === 'reduced';
  let active = false;

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== type) return;
    const { action, clientX, clientY } = event.data;
    if (action === 'pause' || action === 'resume') {
      const next = action === 'pause';
      if (paused === next) return;
      paused = next;
      if (active) window.__APP__.engine[paused ? 'stop' : 'resume']();
    } else if (action === 'pointer' && active && !paused && Number.isFinite(clientX) && Number.isFinite(clientY)) {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY }));
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (active && paused && !document.hidden) {
      queueMicrotask(() => window.__APP__.engine.stop());
    }
  });

  // The original scene swaps its source image for WebGL after texture upload.
  // Keep drawing through that first frame before pausing to honor reduced motion.
  const started = performance.now();
  function announceWhenDrawn(now) {
    const scene = document.getElementById('scene');
    const image = document.getElementById('bg');
    const animated = Boolean(window.__HAIRFX__?.drawn);
    if ((window.__APP__ && animated) || (window.__APP__ && image.naturalWidth && now - started > 1800)) {
      active = true;
      if (paused) {
        scene.style.transition = 'none';
        scene.style.opacity = '1';
        window.__APP__.engine.stop();
      }
      window.parent.postMessage({ type, action: 'ready', animated }, '*');
    } else if (now - started < 10000) {
      requestAnimationFrame(announceWhenDrawn);
    }
  }
  requestAnimationFrame(announceWhenDrawn);
})();
</script>`;

const scriptAssets = Object.fromEntries([...scriptImages]
  .filter((name) => !htmlImages.has(name))
  .map((name) => [name, images[name]]));
const scriptSources = new Map(scripts);
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
const leadingStyles = '<style>\n' + style + '\n</style>';
const embeddedAssets = '<script>window.__CETVIA_WALLPAPER_ASSETS__ = Object.freeze(' + JSON.stringify(scriptAssets) + ');</script>';
const document = index
  .replace('<head>', '<head>\n<meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace(stylesheet, () => leadingStyles + '\n' + embeddedAssets)
  .replace(imageTag, (_, before, name, after) => before + images[name] + after)
  .replace(scriptTag, (_, name) => {
    const script = scriptSources.get(name).replace(imageLiteral, (_, quote, image) => {
      const id = htmlImages.get(image);
      return id ? `document.getElementById(${JSON.stringify(id)}).src`
        : `window.__CETVIA_WALLPAPER_ASSETS__[${JSON.stringify(image)}]`;
    });
    return '<script>\n' + script + '\n</script>';
  })
  .replace('</body>', () => bridge + '\n</body>');

assert.doesNotMatch(document, /<script src=|<link rel="stylesheet"|<img\b[^>]*?\bsrc="assets\//);
await writeFile(output, document, 'utf8');
console.log(`Packed ${scripts.length} scripts and ${Object.keys(images).length} exact WebP assets into ${output}`);
