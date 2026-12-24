// Opt-in live check. No user data, Amap Key or configuration is read.
import { OsrmClient } from '../lib/clients/osrm.js'
const routes = new OsrmClient({ timeoutMs: 20000 })
const samples = {
  berlin: [[13.38886, 52.517037], [13.397634, 52.529407]],
  beijing: [[116.3913, 39.9075], [116.405, 39.914]],
  shanghai: [[121.47, 31.23], [121.48, 31.238]],
}
const city = process.argv[2] ?? 'berlin'
if (!Object.hasOwn(samples, city)) throw Error('Choose berlin, beijing or shanghai')
const [a, b] = samples[city]
for (const mode of ['walking', 'cycling', 'driving']) {
  try {
    const route = await routes.route(a, b, mode, new AbortController().signal)
    if (!route.durationS || !route.distanceM || route.geometry.length < 2) throw Error('路线缺少耗时、距离或轨迹')
    console.log(city, mode, route.distanceM, 'm', route.durationS, 's', route.steps.length, 'steps')
  } catch (error) {
    console.error(city, mode, error.message)
    process.exitCode = 1
  }
}
