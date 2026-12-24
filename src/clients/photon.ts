import { request } from './network.js'
/**
 * Photon (photon.komoot.io) geocoding client — free, keyless, reachable on CN
 * networks (unlike nominatim.openstreetmap.org). Backed by OpenStreetMap data.
 *
 * Usage policy: free public service; be reasonable with request rate. Add a
 * `lang` parameter (default zh) for localized results.
 */
import type { GeocodeResult, LngLat } from '../types.js'

const PUBLIC_PHOTON = 'https://photon.komoot.io'

/** Photon /api search response shape (subset). */
interface PhotonResponse {
  features?: Array<{
    properties?: {
      name?: string
      city?: string
      state?: string
      country?: string
    }
    geometry?: {
      coordinates?: [number, number]
    }
  }>
}

export interface PhotonClientOptions {
  timeoutMs: number
  baseUrl?: string
  lang?: 'zh' | 'en'
}

export class PhotonClient {
  constructor(private readonly opts: PhotonClientOptions) {}

  private async get(path: string, params: Record<string, string>, signal: AbortSignal): Promise<unknown> {
    const url = new URL(`${this.opts.baseUrl ?? PUBLIC_PHOTON}${path}`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    let body: unknown
    try {
      body = await request(url, signal, this.opts.timeoutMs, res => res.json())
    } catch (err) {
      signal.throwIfAborted()
      throw new Error('无法访问 Photon（' + (err instanceof Error ? err.message : '网络异常') + '）。请检查网络或配置高德 amapKey。')
    }
    return body
  }

  /** Forward geocode. */
  async geocode(query: string, signal: AbortSignal): Promise<GeocodeResult> {
    const body = (await this.get(
      '/api/',
      { q: query, limit: '1', lang: this.opts.lang ?? 'zh' },
      signal,
    )) as PhotonResponse
    const first = body.features?.[0]
    if (!first?.geometry?.coordinates) {
      throw new Error(`免费地理编码未找到该地址：${query}。请尝试提供 "lng,lat" 坐标，或配置高德 amapKey 获得更全的地址库。`)
    }
    const [lng, lat] = first.geometry.coordinates
    const props = first.properties ?? {}
    return {
      provider: 'photon',
      formatted: props.name ?? query,
      location: [lng, lat],
      city: props.city,
      district: props.state,
    }
  }

  /** Reverse geocode. */
  async reverseGeocode(location: LngLat, signal: AbortSignal): Promise<GeocodeResult> {
    const body = (await this.get(
      '/reverse',
      { lon: String(location[0]), lat: String(location[1]) },
      signal,
    )) as PhotonResponse
    const first = body.features?.[0]
    if (!first) throw new Error('Photon reverse geocode returned no result')
    const props = first.properties ?? {}
    return {
      provider: 'photon',
      formatted: [props.name, props.city, props.state].filter(Boolean).join('，') || `${location[0]},${location[1]}`,
      location,
      city: props.city,
      district: props.state,
    }
  }
}
