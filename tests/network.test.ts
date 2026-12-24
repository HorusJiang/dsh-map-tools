import { afterEach, expect, it, vi } from 'vitest'
import { AmapClient } from '../src/clients/amap.js'
import { PhotonClient } from '../src/clients/photon.js'
import { NominatimClient } from '../src/clients/nominatim.js'
import { OsrmClient } from '../src/clients/osrm.js'

afterEach(() => vi.unstubAllGlobals())
const opts = { timeoutMs: 40, key: 'dummy', lang: 'en', userAgent: 'test', baseUrl: 'https://delay.invalid' }
const calls = [
  (s: AbortSignal) => new AmapClient(opts).geocode('Berlin', s),
  (s: AbortSignal) => new PhotonClient(opts).geocode('Berlin', s),
  (s: AbortSignal) => new NominatimClient({ ...opts, baseUrl: 'https://n.invalid' }).geocode('Berlin', s),
  (s: AbortSignal) => new OsrmClient({ ...opts, baseUrl: 'https://o.invalid' }).route([0,0],[1,1],'walking',s),
]
it.each(calls.map((call,i) => ({call,i})))('deadline covers response body $i', async ({call}) => {
  vi.stubGlobal('fetch', async (_url: URL, {signal}: RequestInit) => ({
    ok: true, json: () => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))),
  }))
  await expect(call(new AbortController().signal)).rejects.toThrow('超时')
})
it('pre-cancelled calls never start a request', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  const signal = AbortSignal.abort(new Error('用户取消'))
  for (const call of calls) await expect(call(signal)).rejects.toThrow('用户取消')
  expect(fetcher).not.toHaveBeenCalled()
})
it('coalesces geocoding without sharing caller cancellation', async () => {
  const fetcher = vi.fn(async () => Response.json({status:'1',geocodes:[{location:'116,39',formatted_address:'北京'}]}))
  vi.stubGlobal('fetch', fetcher)
  const client = new AmapClient({...opts,timeoutMs:1000})
  const a = new AbortController()
  const first = client.geocode('北京',a.signal)
  const second = client.geocode('北京',new AbortController().signal)
  a.abort(new Error('用户取消'))
  await expect(first).rejects.toThrow('用户取消')
  expect((await second).location).toEqual([116,39])
  expect(fetcher).toHaveBeenCalledTimes(1)
})
