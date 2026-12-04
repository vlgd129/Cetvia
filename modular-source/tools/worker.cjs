'use strict'
// Only this trusted adapter runs in Node. Module source is parsed inside WASM.
const { newQuickJSWASMModuleFromVariant } = require('./vendor/quickjs.cjs')
const variant = {
  type: 'sync',
  importFFI: async () => require('./vendor/ffi.cjs').QuickJSFFI,
  importModuleLoader: async () => require('./vendor/emscripten-module.cjs'),
}

function finish(packet) {
  if (process.connected) process.send(packet, () => process.exit(packet.ok ? 0 : 1))
}

process.once('message', async input => {
  try {
    const engine = await newQuickJSWASMModuleFromVariant(variant)
    const rt = engine.newRuntime()
    rt.setMemoryLimit(16 * 1024 * 1024)
    rt.setMaxStackSize(512 * 1024)
    rt.setInterruptHandler(() => Date.now() >= input.deadline)
    rt.setModuleLoader(name => {
      if (name !== 'cetvia-module') throw Error('仅可导入当前模块。')
      return input.source
    })
    const vm = rt.newContext()
    const pending = new Map()
    let next = 0
    function bind(name, fn) {
      const handle = vm.newFunction(name, fn)
      vm.setProp(vm.global, name, handle)
      handle.dispose()
    }
    bind('__call', (op, data) => {
      if (vm.typeof(op) !== 'string' || vm.typeof(data) !== 'string') throw Error('无效的能力请求。')
      const text = vm.getString(data)
      if (text.length > 96 * 1024 || ++next > 64 || pending.size >= 8) throw Error('能力请求超过限制。')
      const deferred = vm.newPromise()
      pending.set(next, deferred)
      process.send({ type: 'capability', seq: next, op: vm.getString(op), payload: JSON.parse(text) })
      return deferred.handle
    })
    let logCount = 0
    bind('__log', val => {
      if (++logCount <= 64 && vm.typeof(val) === 'string') process.send({ type: 'log', text: vm.getString(val).slice(0, 1500) })
    })
    process.on('message', packet => {
      const deferred = pending.get(packet.seq)
      if (!deferred) return
      pending.delete(packet.seq)
      const msg = vm.newString(JSON.stringify(packet.result))
      deferred.resolve(msg)
      msg.dispose()
      deferred.dispose()
    })
    const context = JSON.stringify({ action: input.action, config: input.config, timeoutMs: input.timeoutMs })
    const args = JSON.stringify(input.args)
    // Only JSON text is transferred to or from the module. The callback never
    // evaluates source in the host, opens an import path or exposes a host object.
    const bootstrap = `
      import {run} from 'cetvia-module'
      const ctx = JSON.parse(${JSON.stringify(context)})
      const args = JSON.parse(${JSON.stringify(args)})
      ctx.signal = Object.freeze({get aborted() { return Date.now() >= ${input.deadline} }})
      ctx.log = message => __log(String(message))
      ctx.call = async (op, payload = {}) => {
        const result = JSON.parse(await __call(String(op), JSON.stringify(payload)))
        if (!result.ok) throw Error(result.message)
        return result.data
      }
      export const result = Promise.resolve().then(() => run(args, ctx)).then(value => {
        const text = JSON.stringify(value)
        if (typeof text !== 'string' || text.length > 160000) throw Error('模块返回值过大或无法序列化。')
        return text
      })
    `
    const result = vm.evalCode(bootstrap, 'cetvia-invocation', { type: 'module' })
    function vmError(handle) {
      const msg = vm.getProp(handle, 'message')
      try { return Error((vm.typeof(msg) === 'string' ? vm.getString(msg) : vm.getString(handle)).slice(0, 300)) }
      finally { msg.dispose() }
    }
    if (result.error) throw vmError(result.error)
    // With top-level await the namespace itself is a promise.
    async function settle(handle) {
      for (;;) {
        if (Date.now() >= input.deadline) throw Error('执行超时。')
        const jobs = rt.executePendingJobs(32)
        if (jobs.error) throw vmError(jobs.error)
        const state = vm.getPromiseState(handle)
        if (state.type === 'fulfilled') return state.value
        if (state.type === 'rejected') throw vmError(state.error)
        await new Promise(resolve => setTimeout(resolve, 2))
      }
    }
    const namespace = await settle(result.value)
    const value = await settle(vm.getProp(namespace, 'result'))
    if (vm.typeof(value) !== 'string') throw Error('模块返回值无法序列化。')
    finish({ type: 'done', ok: true, data: JSON.parse(vm.getString(value)) })
  } catch (error) {
    finish({ type: 'done', ok: false, code: Date.now() >= input.deadline ? 'timeout' : 'module_error', message: String(error.message).slice(0, 300) })
  }
})
