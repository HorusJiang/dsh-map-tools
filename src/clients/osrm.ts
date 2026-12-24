import { PendingRequests, request } from './network.js'
/** OSRM public server client — free route fallback (no API key). */

import type { LngLat, RouteResult, RouteStep } from '../types.js'
import { formatLngLat } from '../types.js'

const PUBLIC_OSRM = 'https://routing.openstreetmap.de'

interface Maneuver {
  type?: string
  modifier?: string
  instruction?: string
  exit?: number
}

const directions = new Map([
  ['uturn', '掉头'], ['straight', '直行'], ['left', '左转'], ['right', '右转'],
  ['slight left', '稍向左转'], ['slight right', '稍向右转'],
  ['sharp left', '向左急转'], ['sharp right', '向右急转'],
])

// OSRM StepManeuver: depart/arrive modifiers describe the side of the road,
// not a turn. A "continue" can still require a U-turn.
function instruction(m: Maneuver | undefined, road: string, lastLeg: boolean): string {
  const named = (action: string) => road ? action + ' · ' + road : action
  if (m?.instruction?.trim()) return named(m.instruction.trim())
  const direction = directions.get(m?.modifier ?? '')
  const side = m?.modifier?.includes('left') ? '向左' : m?.modifier?.includes('right') ? '向右' : ''
  switch (m?.type) {
    case 'depart': return named('出发')
    case 'arrive': return lastLeg ? '到达终点' : '到达途经点'
    case 'roundabout':
    case 'rotary':
      return named(m.exit && m.exit > 0 ? '进入环岛，从第 ' + m.exit + ' 个出口驶出' : '进入环岛')
    case 'exit roundabout':
    case 'exit rotary': return named('离开环岛')
    case 'merge': return named(side + '并入道路')
    case 'on ramp': return named(side + '进入匝道')
    case 'off ramp': return named(side + '从出口驶出')
    case 'fork': return named('在岔路口' + (side || direction || '分道'))
    case 'new name': return named('沿路前行')
    case 'end of road': return named('在道路尽头' + (direction || '转弯'))
    default: return named(direction || '途经路段')
  }
}

/** OSRM /route response shape (subset). */
interface OsrmRouteResponse {
  code: string
  routes?: Array<{
    distance: number
    duration: number
    geometry: string | { coordinates: Array<[number, number]> }
    legs?: Array<{
      steps?: Array<{
        mode?: string
        name?: string
        distance?: number
        duration?: number
        maneuver?: Maneuver
      }>
    }>
  }>
}

export interface OsrmClientOptions {
  timeoutMs: number
  baseUrl?: string
}

export class OsrmClient {
  private readonly pending = new PendingRequests()
  constructor(private readonly opts: OsrmClientOptions) {}

  /**
   * Plan a route. `profile` maps to OSRM profiles: driving | walking | cycling.
   * OSRM has no transit profile — callers must not request transit here.
   */
  async route(
    origin: LngLat,
    destination: LngLat,
    profile: 'driving' | 'walking' | 'cycling',
    signal: AbortSignal,
    via: LngLat[] = [],
  ): Promise<RouteResult> {
    const service = { driving: 'car', walking: 'foot', cycling: 'bike' }[profile]
    const base = this.opts.baseUrl ?? PUBLIC_OSRM + '/routed-' + service
    const pointsArg = [origin, ...via, destination].map(p => formatLngLat(p)).join(';')
    const url = new URL(base + '/route/v1/' + (this.opts.baseUrl ? profile : 'driving') + '/' + pointsArg)
    url.searchParams.set('overview', 'full')
    url.searchParams.set('geometries', 'geojson')
    url.searchParams.set('steps', 'true')
    let body: OsrmRouteResponse
    try {
      body = await this.pending.join(url.href, signal, shared =>
        request(url, shared, this.opts.timeoutMs, res => res.json() as Promise<OsrmRouteResponse>))
    } catch (err) {
      signal.throwIfAborted()
      throw new Error('无法访问 OSRM（' + (err instanceof Error ? err.message : '网络异常') + '）。请检查网络或配置高德 amapKey。')
    }
    if (body.code !== 'Ok' || !body.routes?.length) {
      throw new Error(`OSRM error: ${body.code ?? 'unknown'} (no route between the given points)`)
    }
    const route = body.routes[0]
    if (route.legs?.length !== via.length + 1 || route.legs.some(leg => !leg.steps?.length)
      || ![route.distance, route.duration].every(n => Number.isFinite(n) && n >= 0)) {
      throw new Error('OSRM 路段或耗时不完整，无法确认路线。')
    }
    const modes = route.legs.flatMap(leg => leg.steps!.map(step => step.mode))
    if (!modes.includes(profile) || modes.some(m => m !== profile && m !== 'ferry' && !(profile === 'cycling' && m === 'pushing bike'))) {
      throw new Error('OSRM 返回的出行模式与 ' + profile + ' 不符，已停止展示。')
    }
    const steps: RouteStep[] = []
    for (const [index, leg] of route.legs.entries()) {
      for (const s of leg.steps ?? []) {
        steps.push({
          instruction: instruction(s.maneuver, s.name ?? '', index === route.legs.length - 1),
          distanceM: s.distance ?? 0,
          durationS: s.duration ?? 0,
        })
      }
    }
    const points: LngLat[] =
      !route.geometry || typeof route.geometry === 'string'
        ? []
        : (route.geometry.coordinates ?? []).map(([lng, lat]) => [lng, lat])
    return {
      provider: 'osrm',
      fetchedAt: new Date().toISOString(),
      distanceM: route.distance ?? 0,
      durationS: route.duration ?? 0,
      polyline: route.geometry ? JSON.stringify(route.geometry) : '',
      points,
      // OSRM 的 `overview=full` 就是完整路线几何，直接复用。
      geometry: points,
      steps,
    }
  }
}
