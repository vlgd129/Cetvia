// App-owned background services start independently of route mounting. A late
// memory initialization cannot start a child after shutdown has begun.
function createStartupServices({ memory, starmap, report = () => {} }) {
  let starting
  let closing
  let closed = false
  return {
    start() {
      if (closed) return Promise.resolve({ ok: false, code: 'CETVIA_CLOSING' })
      starting ??= Promise.resolve(memory).then(ready => {
        if (closed) return { ok: false, code: 'CETVIA_CLOSING' }
        if (!ready) return { ok: false, code: 'CETVIA_STARMAP_MEMORY_UNAVAILABLE' }
        return starmap.open()
      }).catch(() => ({ ok: false, code: 'CETVIA_STARMAP_START_FAILED' })).then(result => {
        report(result)
        return result
      })
      return starting
    },
    close() {
      closed = true
      closing ??= Promise.resolve().then(() => starmap.close()).catch(() => false).then(stopped => {
        if (!stopped) closing = undefined
        return stopped
      })
      return closing
    },
  }
}
module.exports = { createStartupServices }
