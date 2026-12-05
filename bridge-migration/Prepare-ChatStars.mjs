// Prepare an overlay for the user's installed bridge while preserving its existing code.
// node Prepare-ChatStars.mjs <bridge-root> <empty-stage-root>
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [bridge, stage] = process.argv.slice(2)
assert.ok(path.isAbsolute(bridge) && path.isAbsolute(stage))
assert.ok(!fs.existsSync(stage) || fs.readdirSync(stage).length === 0, 'Use an empty stage')
const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(stage, 'src')
const marker = '// CETVIA_CONSOLE_CHAT_STARS_V1'
const plan = []
const digest = value => createHash('sha256').update(value).digest('hex')

function record(name, next) {
  const installed = path.join(bridge, 'src', name)
  const previous = fs.existsSync(installed) ? fs.readFileSync(installed) : null
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, name), next, { flag: 'wx' })
  plan.push({ file: 'src/' + name, before: previous ? digest(previous) : null, after: digest(next) })
}
function integrate(name, changes) {
  const saved = fs.readFileSync(path.join(bridge, 'src', name), 'utf8')
  const newline = saved.includes('\r\n') ? '\r\n' : '\n'
  let text = saved.replaceAll('\r\n', '\n')
  if (!text.includes(marker)) {
    for (const [anchor, extra] of changes) {
      const start = text.indexOf(anchor)
      assert.ok(start !== -1 && text.indexOf(anchor, start + anchor.length) === -1, 'Unexpected ' + name + ' at ' + anchor)
      text = text.slice(0, start) + extra + '\n' + text.slice(start)
    }
  }
  for (const [, extra] of changes) assert.ok(text.includes(extra), 'Incomplete chat star overlay for ' + name)
  record(name, text.replaceAll('\n', newline))
}

integrate('starmap.js', [
  ["import fs from 'node:fs';", marker + "\nimport chatStarStore from './console-chat-stars.cjs';"],
  ['export function rememberFact(', [
    'export function consoleChatStar(body) {',
    '  return chatStarStore.handleChatStar({ db, tokensOf, writePaused: freeWindowActive }, body);',
    '}',
  ].join('\n')],
  // Vector generation awaits an external service. Undo can remove its target
  // during that await; never reinsert an orphan or a vector for changed text.
  ['    const h = String(r.content).slice(0, 200);',
    "    if (!db.prepare('SELECT 1 FROM memories WHERE id=? AND content=?').get(r.id, r.content)) continue;"],
])
integrate('bridge.js', [
  ["import { starmapPageHtml } from './starmap-page.js';", marker + "\nimport { consoleChatStar } from './starmap.js';"],
  ["      if (req.method === 'GET' && url.pathname === '/starmap') {", [
    "      if (req.method === 'POST' && url.pathname === '/api/console/chat-star') {",
    "        if (!tokenMatches || !req.headers['x-console-token'] || url.search ||",
    "            !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {",
    "          sendJson({ ok: false, code: 'UNAUTHORIZED' }, 403); return;",
    '        }',
    "        if (!starmapReady) { sendJson({ ok: false, code: 'CETVIA_STAR_UNAVAILABLE' }, 503); return; }",
    '        try {',
    '          const body = await readBody();',
    '          sendJson(consoleChatStar(body));',
    '        } catch (error) {',
    "          const known = typeof error.code === 'string' && /^CETVIA_(STAR_|MEMORY_INPUT_)/.test(error.code);",
    "          sendJson({ ok: false, code: known ? error.code : 'CETVIA_STAR_UNAVAILABLE' }, error.statusCode || 503);",
    '        }',
    '        return;',
    '      }',
  ].join('\n')],
])
record('console-chat-stars.cjs', fs.readFileSync(path.join(here, 'console-chat-stars.cjs')))
fs.writeFileSync(path.join(stage, 'chat-star-plan.json'), JSON.stringify(plan, null, 2), { flag: 'wx' })
console.log('Prepared bridge chat star overlay.')
