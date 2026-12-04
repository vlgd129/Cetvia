// Shared planning engine: absolute timestamps and persistent per-window history.
import fs from 'node:fs'
import path from 'node:path'
import { dshPath } from '../lib/paths.mjs'
import { readNightConfig } from '../lib/night-config.mjs'
import { makePlan, completePlan, dayOf } from '../lib/night-plan.mjs'
const STATE = dshPath('whale-night.json')
const load = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')) } catch { return {} } }
const save = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n') }
const [cmd, ...args] = process.argv.slice(2)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
if (cmd === 'plan') {
  // EMPTY_RUN_GUARD_V1（2026-11-08）：今天已经「无新片」空跑过 2 次，就别再醒了——
  // 候选池撞空时她会一次次白醒，主人看着像她偷懒。空跑次数从 whale-log 当天记录里数。
  const emptyToday = (() => {
    try {
      const logPath = dshPath('whale-log.jsonl')
      const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean)
      let n = 0
      for (const line of lines) {
        try {
          const e = JSON.parse(line)
          if (String(e.at || '').slice(0, 10) !== dayOf()) continue
          if (/无新片|没有新片|无片/.test(String(e.note || ''))) n += 1
        } catch {}
      }
      return n
    } catch { return 0 }
  })()
  const base = load()
  if (emptyToday >= 2) {
    const done = { ...base, action: 'done', done: true, reason: `今天已经空跑 ${emptyToday} 次（候选池撞空），不再醒了` }
    save(STATE, done)
    console.log(JSON.stringify(done, null, 2))
  } else {
    const p = makePlan(readNightConfig(), base)
    save(STATE, p)
    console.log(JSON.stringify(p, null, 2))
  }
} else if (cmd === 'mark') {
  save(dshPath('whale-wake'), { date: dayOf(), at: new Date().toISOString(), by: 'task' })
  console.log('已留唤醒标记')
} else if (cmd === 'status') {
  console.log(JSON.stringify({ config: readNightConfig(), state: load() }, null, 2))
} else if (cmd === 'clock') {
  if (args.includes('--test')) {
    await sleep(Math.max(0, Number(args[args.indexOf('--test') + 1] ?? 5)) * 1000)
    console.log('WHALE_WAKE (test; 不修改正式计划)')
  } else {
    const p = makePlan(readNightConfig(), load())
    save(STATE, p)
    if (p.action === 'done') console.log('WHALE_DONE ' + p.reason)
    else {
      while (Date.now() < p.atMs) {
        await sleep(Math.min(60000, p.atMs - Date.now()))
        const current = load()
        if (current.fired || current.atMs !== p.atMs || current.action !== p.action) {
          console.log('WHALE_DONE 计划已由宿主处理或更新'); process.exit(0)
        }
      }
      if (Date.now() >= p.endsAt) console.log('WHALE_DONE 窗口已结束，不补发过期唤醒')
      else {
        save(STATE, completePlan(p))
        console.log(p.action === 'skip' ? 'WHALE_SKIP ' + p.reason : 'WHALE_WAKE at=' + p.atText)
      }
    }
  }
} else { console.error('用法: night plan | clock [--test 秒] | mark | status'); process.exitCode = 2 }
