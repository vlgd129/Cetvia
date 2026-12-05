'use strict'

const path = require('node:path')
const { createHash } = require('node:crypto')
const { readJson } = require('./cetvia-external-send.cjs')
const { jsonBody, loopbackOrigin } = require('./cetvia-qq-status.cjs')

const fault = code => Object.assign(new Error(code), { code })

// Bind the destination to the desktop configuration and the currently signed-in
// panel. A draft cannot move to a different bridge when its settings change.
async function partnerStarSession(local, access) {
  const settings = await readJson(path.join(local, 'cetvia-config.json'), 4096, true)
  const bridge = settings?.existingBridge
  const origin = loopbackOrigin(bridge?.origin)
  if (settings?.mode !== 'existing-bridge' || !origin || !/^[a-z]:[\\/]/i.test(bridge.bridgeConfig) ||
      path.basename(bridge.bridgeConfig).toLowerCase() !== 'config.json') throw fault('CETVIA_STAR_BRIDGE_CHANGED')
  if (access?.origin !== origin || typeof access.token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(access.token)) {
    throw fault('CETVIA_STAR_BRIDGE_AUTH')
  }
  const config = await readJson(bridge.bridgeConfig, 1024 * 1024)
  const owner = String(config.ownerQQ ?? '').trim()
  if (!/^\d+$/.test(owner) || !Number.isSafeInteger(Number(owner)) || Number(owner) <= 0 ||
      (bridge.key !== undefined && bridge.key !== 'private:' + Number(owner)) ||
      Number(config.consolePort ?? 3100) !== Number(new URL(origin).port)) throw fault('CETVIA_STAR_BRIDGE_CHANGED')
  const signature = createHash('sha256').update(JSON.stringify([origin, path.resolve(bridge.bridgeConfig), owner, access.token])).digest('hex')
  return { origin, token: access.token, signature }
}

async function requestPartnerStar(session, data, fetchImpl = fetch) {
  let response, result
  try {
    response = await fetchImpl(session.origin + '/api/console/chat-star', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6500),
      headers: { 'content-type': 'application/json', 'x-console-token': session.token },
      body: JSON.stringify(data),
    })
    result = await jsonBody(response, 768 * 1024)
  } catch { throw fault('CETVIA_STAR_BRIDGE_UNREACHABLE') }
  if (response.status === 401 || response.status === 403) throw fault('CETVIA_STAR_BRIDGE_AUTH')
  if (response.status === 404 || response.status === 405) throw fault('CETVIA_STAR_BRIDGE_UPDATE')
  if (!response.ok || result?.ok !== true) throw fault(result?.code || result?.error || 'CETVIA_STAR_UNAVAILABLE')
  if (data.action === 'origin') return result.origin ?? null
  if (result.saved === null && data.action !== 'save') return null
  const saved = result.saved
  if (typeof saved?.key !== 'string' || !/^[1-9]\d{0,15}$/.test(saved.key) || !Number.isSafeInteger(Number(saved.key)) ||
      typeof saved.title !== 'string' || typeof saved.stamp !== 'string' || !Number.isSafeInteger(saved.revision) ||
      typeof saved.canUndo !== 'boolean' || typeof saved.includesQuestion !== 'boolean') throw fault('CETVIA_STAR_UNAVAILABLE')
  return saved
}

module.exports = { partnerStarSession, requestPartnerStar }
