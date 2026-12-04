const fs = require('node:fs')
const path = require('node:path')

function present(file) {
  try { fs.lstatSync(file); return true }
  catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

function resolveCetviaMemoryPath({ local, userData = path.join(local, 'desktop', 'profile') }) {
  const legacy = path.join(local, 'memory.db')
  const profile = path.join(userData, 'memory.db')
  if (present(legacy)) return legacy
  if (present(profile)) return profile
  if (present(path.join(local, 'cetvia-config.json')) || present(path.join(local, 'onboarding.json'))) return legacy
  return present(userData) ? profile : legacy
}

module.exports = { resolveCetviaMemoryPath }
