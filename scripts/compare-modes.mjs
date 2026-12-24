// Offline comparison using the registered tools, real throttlers and controlled latency.
import { Context } from '@deepseek-ai/cordis'
import { registerRouteTools } from '../lib/tools/routes.js'
import { AmapClient } from '../lib/clients/amap.js'
import { OsrmClient } from '../lib/clients/osrm.js'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'

async function measure(free, parallel) {
  const ctx = new Context()
  const tools = []
  ctx.provide('tools', { register(tool) { tools.push(tool); return () => {} } })
  const opts = { timeoutMs: 10000 }
  const amap = free ? undefined : new AmapClient({ ...opts, key: 'offline', maxQps: 2 })
  registerRouteTools(ctx, { amap, osrm: new OsrmClient(opts),
    resolve: async (text, signal) => (await amap.geocode(text, signal)).location })
  const modes = tools.filter(t => t.name !== 'map_transit_route')
  const args = free ? { origin: '13,52', destination: '13.1,52' } : { origin: 'A', destination: 'B' }
  assert.equal(modes.length, 3)
  assert.ok(modes.every(t => t.isConcurrencySafe(args)))
  const times = []
  const original = globalThis.fetch
  globalThis.fetch = async url => {
    times.push(performance.now())
    await wait(800)
    const mode = url.pathname.includes('foot') ? 'walking' : url.pathname.includes('bike') ? 'cycling' : 'driving'
    return Response.json(free
      ? { code: 'Ok', routes: [{ distance: 900, duration: 300, geometry: {coordinates:[[13,52],[13.1,52]]}, legs: [{steps:[{mode}]}] }] }
      : { status: '1', geocodes: [{ location: url.searchParams.get('address') === 'A' ? '116,39' : '116.1,39' }],
          route: { paths: [{distance:'900',cost:{duration:'300'},steps:[]}] } })
  }
  const start = performance.now()
  try {
    const call = tool => tool.execute(args, { signal: new AbortController().signal })
    if (parallel) await Promise.all(modes.map(call))
    else for (const tool of modes) await call(tool)
    assert.equal(times.length, free ? 3 : 5)
    const minGap = Math.min(...times.slice(1).map((t, i) => t - times[i]))
    assert.ok(minGap >= (free ? 1000 : 490))
    console.log(free ? 'OSRM' : 'Amap', parallel ? 'parallel' : 'serial',
      Math.round(performance.now() - start), 'ms, requests', times.length, 'min interval', Math.round(minGap), 'ms')
  } finally { globalThis.fetch = original }
}
for (const free of [false, true]) {
  await measure(free, false)
  if (free) await wait(1100)
  await measure(free, true)
}
