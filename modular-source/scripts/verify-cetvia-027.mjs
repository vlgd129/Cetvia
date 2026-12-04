import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Release QA orchestrator. All child checks use synthetic bridge/identity data;
// no POST to QQ, DSH or production bridge is allowed by their fixtures.
const root = fileURLToPath(new URL('../', import.meta.url))
const installed = existsSync(path.join(root, 'app-core/chat/server.mjs')) || existsSync(path.join(root, 'tools/chat/server.mjs'))
const sandbox = process.argv.includes('--no-browser-sandbox')
assert.ok(process.argv.slice(2).every(arg => arg === '--no-browser-sandbox'), 'Unknown option')
const outputBase = path.resolve(root, installed ? 'local/verification' : '../../outputs/Cetvia')
await mkdir(outputBase, { recursive: true })
const output = await mkdtemp(path.join(outputBase, 'qa027-'))

function run(script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts', script), ...args], {
      cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, TEMP: output, TMP: output },
    })
    let stdout = ''; let stderr = ''
    child.stdout.on('data', data => { stdout += String(data) })
    child.stderr.on('data', data => { stderr += String(data) })
    child.on('error', reject)
    child.on('close', code => resolve({ script, code, stdout: stdout.slice(-16000), stderr: stderr.slice(-4000) }))
  })
}

const local = await run('verify-cetvia-local-026.mjs', [...(sandbox ? ['--no-browser-sandbox'] : []), '--empty-memory'])
assert.equal(local.code, 0, local.stderr || local.stdout)
const chat = await run('verify-cetvia-chat-026.mjs', sandbox ? ['--no-browser-sandbox'] : [])
assert.equal(chat.code, 0, chat.stderr || chat.stdout)
const onboarding = await run('verify-cetvia-onboarding-027.mjs', sandbox ? ['--no-browser-sandbox'] : [])
assert.equal(onboarding.code, 0, onboarding.stderr || onboarding.stdout)

function lastJson(stdout) {
  const lines = stdout.trim().split(/\r?\n/).reverse()
  for (const line of lines) { try { return JSON.parse(line) } catch {} }
  return null
}
const localResult = lastJson(local.stdout)
const chatResult = lastJson(chat.stdout)
const onboardingResult = lastJson(onboarding.stdout)
assert.equal(localResult?.status, 'passed')
assert.equal(chatResult?.status, 'passed')
assert.equal(chatResult?.productionSendCalls, 0)
assert.equal(chatResult?.images?.allProxy, true)
assert.equal(localResult?.emptyMemory, true)
assert.equal(localResult?.additionalNavigationRequests, 0)
assert.equal(localResult?.scrollPreserved, '10/10')
assert.equal(localResult?.draftPreserved, '10/10')
assert.equal(localResult?.starmapOwnedChildStopped, true)
assert.equal(localResult?.starmapStartedBeforeRoute, true)
assert.equal(onboardingResult?.status, 'passed')
const report = {
  status: 'passed', version: '0.2.7', installed, browserSandbox: !sandbox,
  blankInstance13Pages: { output: localResult.output, screenshots: localResult.screenshots, checks: localResult.pageChecks, noBridgeRequests: localResult.bridgeRequests || 0 },
  localPersistence: { personaSavedByUI: localResult.personaSavedByUI, paramsSavedByUI: localResult.paramsSavedByUI,
    roundTrips: localResult.localRoundTrips, scroll: localResult.scrollPreserved, draft: localResult.draftPreserved },
  starmap: { startedBeforeRoute: localResult.starmapStartedBeforeRoute, iframeRetained: localResult.starmapIframeRetained, ownedChildStopped: localResult.starmapOwnedChildStopped },
  chat: { output: chatResult.output, screenshots: chatResult.screenshots, measurements: chatResult.measurements, images: chatResult.images,
    productionSendCalls: chatResult.productionSendCalls },
  onboarding: onboardingResult,
  limitations: ['Synthetic browser bridge and blank local instance only', 'No real QQ/DSH send or login', 'Use a real installed copy for EXE cold-start and first-run wizard'],
  onboardingStdout: onboarding.stdout.slice(-4000)
}
await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify({ status: report.status, output, pages: 13, chatStates: 3,
  stickerProxy: true, productionSendCalls: 0, scroll: '10/10', draft: '10/10', onboarding: onboardingResult?.status === 'passed' }))
