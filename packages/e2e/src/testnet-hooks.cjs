// Preloaded into the testnet process (node --require) by run.mjs.
//
// Why: the testnet simulation is random and driven by the wall clock (a state
// update every 60 seconds). These hooks make it deterministic and fast without
// adding test-only code to the testnet:
//   1. Math.random, when called from Simulation, is a seeded PRNG (E2E_SEED).
//   2. Date.now(), when called from Simulation or StateUpdater, is a virtual
//      clock that starts at E2E_VIRTUAL_CLOCK_BASE and advances one minute per
//      simulation tick.
//   3. The 60-second setInterval is captured; run.mjs triggers ticks with
//      POST /tick on E2E_CONTROL_PORT instead of waiting.
// The hooks match on file names in the call stack, so a renamed file silently
// disables one. GET /status reports which hooks engaged, and run.mjs refuses to
// run if any did not.
'use strict'

const http = require('http')
const { isMainThread } = require('worker_threads')

const status = {
  seeded: false,
  virtualClockHits: 0,
  tickControl: false,
  ticks: 0,
}

if (isMainThread) {
  installSeededRandom()
  installVirtualClock()
  installTickControl()
}

function installSeededRandom() {
  const seed = Number(process.env.E2E_SEED)
  if (!Number.isFinite(seed)) return
  let state = seed >>> 0
  const realRandom = Math.random
  // Only the Simulation draws from the seeded stream, so library code that
  // also calls Math.random cannot shift the sequence.
  const simulationFrame = /[/\\]Simulation\.[cm]?[jt]sx?:/
  // mulberry32
  Math.random = function seededRandom() {
    if (!simulationFrame.test(new Error().stack || '')) return realRandom()
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  status.seeded = true
}

function installVirtualClock() {
  const base = Number(process.env.E2E_VIRTUAL_CLOCK_BASE)
  if (!Number.isFinite(base)) return
  const realNow = Date.now
  const simulationFrame = /[/\\](Simulation|StateUpdater)\.[cm]?[jt]sx?:/
  Date.now = function now() {
    if (simulationFrame.test(new Error().stack || '')) {
      status.virtualClockHits++
      return base + status.ticks * 60_000
    }
    return realNow()
  }
}

function installTickControl() {
  const port = Number(process.env.E2E_CONTROL_PORT)
  if (!Number.isFinite(port)) return
  const realSetInterval = global.setInterval
  let tick

  global.setInterval = function patchedSetInterval(fn, ms, ...args) {
    if (ms !== 60_000 || tick) return realSetInterval(fn, ms, ...args)
    tick = () => {
      status.ticks++
      return fn(...args)
    }
    status.tickControl = true
    return inertTimer()
  }

  const server = http.createServer((req, res) => {
    const reply = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET' && req.url === '/status') return reply(200, status)
    if (req.method === 'POST' && req.url === '/tick') {
      if (!tick)
        return reply(409, { error: 'no simulation interval captured', status })
      tick()
      return reply(200, status)
    }
    reply(404, { error: 'not found' })
  })
  server.on('error', (e) => console.error('[e2e-hooks] control server', e))
  server.listen(port, '127.0.0.1')
  server.unref()
}

function inertTimer() {
  return {
    ref() {
      return this
    },
    unref() {
      return this
    },
    hasRef() {
      return false
    },
    refresh() {
      return this
    },
    close() {},
    [Symbol.toPrimitive]() {
      return 0
    },
  }
}
