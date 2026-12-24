import { PendingRequests, request as network } from './network.js'
/** Amap (高德) Web Service API client. */

import type { GeocodeResult, LngLat, PoiResult, RouteAlternative, RouteResult, RouteStep } from '../types.js'
import { formatLngLat } from '../types.js'
import { decodeAmapPolyline, dedupeGeometry, compactLine } from '../geo.js'

const REST = 'https://restapi.amap.com/'

// ---------------------------------------------------------------------------
// 配额保护层
//
// 高德个人开发者 key 的 QPS 上限极低（常见 3 QPS/秒，超限返回错误码 10021
// CUQPS_HAS_EXCEEDED_THE_LIMIT），而一次工具调用（尤其 map_transit_route）
// 内部可能连发 1~5 个请求；多个工具并行时瞬时请求数很容易击穿配额，导致
// 用户看到一串 10021 报错。这里做三层防护：
//
//   1. 限速排队：RateLimiter 把任意两次请求的最小间隔钳制在 1000/maxQps
//      （默认 2 QPS，低于高德常见上限、留余量），并发请求排队等待而不是
//      同时发出；
//   2. 结果缓存：geocode / route / POI 按参数做 TTL 内存缓存，同一会话中
//      相同请求直接命中缓存，不再消耗配额（transit 的 resolveCity 会命中
//      resolve 刚写下的 geocode 缓存，省掉重复请求）；
//   3. 错误分类 + 重试：10020/10021（QPS 超限）标记为可重试，在客户端内
//      退避重试；10022/10023（日配额超限）重试无意义，直接给出友好中文
//      提示。上层工具按"任何高德失败都降级免费源"处理（见 tools/routes.ts），
//      不区分是不是配额错误。
// ---------------------------------------------------------------------------

/** 配额类错误（QPS 或日配额超限）。retryable=true 时短期内重试可能成功
 *  （QPS 超限），false 表示重试无意义（日配额已用尽）。 */
export class AmapQuotaError extends Error {
  constructor(
    readonly infocode: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'AmapQuotaError'
  }
}

/** Sleep that honors an AbortSignal (rejects with the abort reason). */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const onAbort = () => {
      if (timer) clearTimeout(timer)
      cleanup()
      reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason ?? 'aborted')))
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
  })
}

/**
 * 串行链 + 最小间隔限速器：所有请求排成一条 promise 链，每个请求在拿到
 * 自己的发送窗口前等待（与前一个请求至少间隔 intervalMs）。并发调用
 * acquire 时天然排队，不会同时发出请求。
 */
class RateLimiter {
  private tail: Promise<unknown> = Promise.resolve()
  private lastSend = 0

  constructor(private readonly intervalMs: number) {}

  /** 排队等待自己的发送窗口；signal 中断时抛错。 */
  acquire(signal: AbortSignal): Promise<void> {
    const run = this.tail.then(async () => {
      signal.throwIfAborted()
      const now = Date.now()
      const wait = Math.max(0, this.lastSend + this.intervalMs - now)
      if (wait > 0) await sleep(wait, signal)
      this.lastSend = Date.now()
    })
    // 链继续推进：某个请求失败（如被 abort）不阻塞后续请求。
    this.tail = run.catch(() => undefined)
    return new Promise<void>((resolve, reject) => {
      const cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
      run.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
    })
  }
}

/** 简单的 TTL + 容量上限内存缓存（插入序近似 LRU 淘汰）。 */
class TtlCache<V> {
  private store = new Map<string, { value: V; expiresAt: number }>()

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 300,
  ) {}

  get(key: string): V | undefined {
    const entry = this.store.get(key)
    if (!entry) return undefined
    if (entry.expiresAt < Date.now()) {
      this.store.delete(key)
      return undefined
    }
    // LRU touch：删了重插，保持最近使用的在末尾。
    this.store.delete(key)
    this.store.set(key, entry)
    return entry.value
  }

  set(key: string, value: V): void {
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value
      if (oldest !== undefined) this.store.delete(oldest)
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs })
  }
}

/** 各请求类型的缓存 TTL。 */
const CACHE_TTL = {
  geo: 24 * 60 * 60 * 1000, // 地理编码结果基本不变
  route: 5 * 60 * 1000, // 缩短路线缓存，减少旧耗时的影响
  poi: 60 * 60 * 1000,
} as const

/**
 * Amap v5 driving/walking/bicycling direction response shape (subset)。
 *
 * 注意字段名是 v5 的：方案耗时在 `cost.duration`，分段距离/耗时在
 * `step_distance` / `cost.duration`；`duration`/`distance` 是 v3 的写法，
 * v5 不返回，这里保留为兼容兜底。`polyline` 只有带 `show_fields=polyline`
 * 请求时才存在——不带就是"直线"（实测见 CHANGELOG 0.6.0 前的排查记录）。
 */
interface DirectionV5Response {
  fetchedAt: string
  route: {
    paths: Array<{
      distance: string
      /** v5：需 show_fields=cost。 */
      cost?: { duration?: string; tolls?: string }
      /** v3 兼容字段（v5 不返回）。 */
      duration?: string
      steps: Array<{
        instruction: string
        /** v5 字段名。 */
        step_distance?: string
        /** v3 兼容字段。 */
        distance?: string
        /** v5：分段耗时。 */
        cost?: { duration?: string }
        /** v3 兼容字段。 */
        duration?: string
        /** 仅当请求 show_fields=polyline 时返回。 */
        polyline?: string
      }>
    }>
  }
}

/** Amap v5 transit integrated response shape (subset). */
interface TransitV5Response {
  fetchedAt: string
  route: {
    transits: Array<{
      distance: string
      /** v5：需 show_fields=cost（公交方案耗时在这里）。 */
      cost?: { duration?: string }
      /** v3 兼容字段（v5 不返回）。 */
      duration?: string
      segments: Array<{
        walking?: {
          distance?: string
          cost?: { duration?: string }
          duration?: string
          /** 步行段的起终点（v5 给 "lng,lat"），steps 无折线时用它连直线。 */
          origin?: string
          destination?: string
          steps?: Array<{ polyline?: string }>
        }
        bus?: {
          buslines?: Array<{
            name: string
            /** 该线路的完整几何（紧凑折线串）；v5 实测为空值，需用站点兜底。 */
            polyline?: string
            departure_stop?: { name: string; location?: string }
            arrival_stop?: { name: string; location?: string }
          }>
        }
        /** 火车/城际：只有上下车站点坐标，没有折线。 */
        railway?: {
          name?: string
          departure_stop?: { name?: string; location?: string }
          arrival_stop?: { name?: string; location?: string }
        }
        /** 打车段：起点/终点坐标。 */
        taxi?: { origin?: string; destination?: string }
        entrance?: { name?: string; location?: string }
        exit?: { name?: string; location?: string }
      }>
    }>
  }
}

/** 解析高德的 `"lng,lat"` 坐标字段（`location`、`taxi.origin` 等）。 */
function parseAmapLocation(text: string | undefined): LngLat | undefined {
  if (typeof text !== 'string') return undefined
  const parts = text.split(',')
  if (parts.length !== 2 || parts.some(p => !p.trim())) return undefined
  const lng = Number(parts[0])
  const lat = Number(parts[1])
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return undefined
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return undefined
  return [lng, lat]
}

/**
 * 读方案/分段的耗时（秒）。
 * v5 放在 `cost.duration`，v3 放在 `duration`——两个都读，v5 优先。
 */
function readDuration(node: { cost?: { duration?: string }; duration?: string } | undefined): number {
  const value = Number(node?.cost?.duration ?? node?.duration ?? 0)
  return Number.isFinite(value) ? value : 0
}

/** 读分段距离（米）：v5 是 `step_distance`，v3 是 `distance`。 */
function readStepDistance(step: { step_distance?: string; distance?: string }): number {
  const value = Number(step.step_distance ?? step.distance ?? 0)
  return Number.isFinite(value) ? value : 0
}

/**
 * 把途经点编成高德 v5 的入参格式 `"lng,lat;lng,lat"`；空列表得到空串。
 *
 * 往返二进制的坐标交给 `formatLngLat`：高德只认十进制写法，科学计数法
 * （`1e-7` 之类）会被当成非法坐标拒绝。
 *
 * @param points - 途经点序列（已解析成坐标）。
 * @returns 入参文本；没有有效途经点时为空串。
 */
function formatWaypoints(points: readonly LngLat[] | undefined): string {
  if (!Array.isArray(points) || points.length === 0) return ''
  const parts: string[] = []
  for (const point of points) {
    if (!Array.isArray(point) || point.length < 2) continue
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue
    parts.push(formatLngLat([point[0], point[1]]))
  }
  return parts.join(';')
}

/**
 * 把 `paths[1..]` 投影成备选方案摘要。
 *
 * 只留距离与耗时：备选不具备"经过哪条路"的细节，而模型要回答的正是
 * "有没有更快的走法"。缺字段的坏方案直接跳过，不让一条脏数据废掉整批。
 *
 * @param paths - 主方案之后的 `paths` 元素。
 * @returns 备选方案数组（可能为空）。
 */
function readAlternatives(
  paths: ReadonlyArray<{ distance?: string; cost?: { duration?: string }; duration?: string }>,
): RouteAlternative[] {
  const out: RouteAlternative[] = []
  for (const path of paths) {
    const distanceM = Number(path.distance ?? 0)
    if (!Number.isFinite(distanceM) || distanceM <= 0) continue
    out.push({ provider: 'amap', distanceM, durationS: readDuration(path) })
  }
  return out
}

/**
 * 从公交分段里尽力拼出路线几何。
 *
 * 公交响应没有"整条线"的折线，只有各段的碎片：步行段有 `steps[].polyline`，
 * 公交段有线路 `polyline`，火车/打车段只有站点坐标。这里按分段顺序拼接；
 * 缺折线的分段用两端站点坐标连一条直线（示意图够用，且不会画错方向）。
 * 拿不到任何可用碎片时返回空数组，由调用方回退成起终点直线。
 *
 * @param segments - 高德公交响应的一条方案的分段数组。
 * @returns 拼接后的几何点（可能为空）。
 */
function transitGeometry(segments: TransitV5Response['route']['transits'][number]['segments']): LngLat[] {
  const line: LngLat[] = []
  const push = (points: readonly LngLat[]): void => {
    for (const point of points) line.push(point)
  }
  const straight = (from: string | undefined, to: string | undefined): void => {
    const a = parseAmapLocation(from)
    const b = parseAmapLocation(to)
    if (a) push([a])
    if (b) push([b])
  }
  for (const segment of segments) {
    const walking = segment.walking
    if (walking) {
      const fromSteps = (walking.steps ?? []).flatMap((step) => decodeAmapPolyline(step.polyline))
      if (fromSteps.length >= 2) push(fromSteps)
      // v5 的步行 steps 折线实测为空，退成步行段自身的起终点直线。
      else straight(walking.origin, walking.destination)
    }
    const busline = segment.bus?.buslines?.[0]
    if (busline) {
      const decoded = decodeAmapPolyline(busline.polyline)
      if (decoded.length > 0) push(decoded)
      else straight(busline.departure_stop?.location, busline.arrival_stop?.location)
    }
    if (segment.railway) {
      straight(segment.railway.departure_stop?.location, segment.railway.arrival_stop?.location)
    }
    if (segment.taxi) straight(segment.taxi.origin, segment.taxi.destination)
    const entrance = parseAmapLocation(segment.entrance?.location)
    if (entrance) push([entrance])
    const exit = parseAmapLocation(segment.exit?.location)
    if (exit) push([exit])
  }
  return line
}

export interface AmapClientOptions {
  key: string
  timeoutMs: number
  /** 每秒最大高德请求数（默认 2，低于高德常见 3 QPS 上限，留余量防 10021）。 */
  maxQps?: number
}

export class AmapClient {
  private readonly pending = new PendingRequests()
  private readonly limiter: RateLimiter
  private readonly geoCache = new TtlCache<unknown>(CACHE_TTL.geo)
  private readonly routeCache = new TtlCache<unknown>(CACHE_TTL.route)
  private readonly poiCache = new TtlCache<unknown>(CACHE_TTL.poi)
  /** 静态地图字节缓存：同一张图不重复计费。 */
  private readonly mapCache = new TtlCache<Uint8Array>(CACHE_TTL.poi)

  constructor(private readonly opts: AmapClientOptions) {
    // 钳制在 [0.2, 100] QPS：避免配置了 0/负数，也避免测试设极大值时的计时噪声。
    const qps = Math.max(0.2, Math.min(100, opts.maxQps ?? 2))
    this.limiter = new RateLimiter(1000 / qps)
  }

  /**
   * 带配额保护的统一请求入口：限速排队 → 缓存命中 → 请求 → 可重试错误退避
   * 重试 → 写入缓存。
   */
  private async request<T>(
    path: string,
    params: Record<string, string>,
    signal: AbortSignal,
    opts: { cache?: TtlCache<unknown>; cacheKey?: string; retries?: number } = {},
  ): Promise<T> {
    signal.throwIfAborted()
    if (opts.cache && opts.cacheKey) {
      const hit = opts.cache.get(opts.cacheKey)
      if (hit !== undefined) return hit as T
    }
    const key = opts.cacheKey ?? JSON.stringify([path, params])
    return this.pending.join(key, signal, async shared => {
      const deadline = AbortSignal.timeout(this.opts.timeoutMs)
      const combined = AbortSignal.any([shared, deadline])
      try {
        return await this.load<T>(path, params, combined, opts)
      } catch (err) {
        if (deadline.aborted) throw new Error('高德请求超时，请检查网络或增加超时时间。')
        throw err
      }
    })
  }

  private async load<T>(path: string, params: Record<string, string>, signal: AbortSignal,
    opts: { cache?: TtlCache<unknown>; cacheKey?: string; retries?: number }): Promise<T> {
    const retries = opts.retries ?? 0
    let attempt = 0
    for (;;) {
      try {
        await this.limiter.acquire(signal)
        signal.throwIfAborted()
        if (opts.cache && opts.cacheKey) {
          const cached = opts.cache.get(opts.cacheKey)
          if (cached !== undefined) return cached as T
        }
        const body = await this.rawGet<T>(path, params, signal)
        if (opts.cache && opts.cacheKey) opts.cache.set(opts.cacheKey, body)
        return body
      } catch (err) {
        if (err instanceof AmapQuotaError && err.retryable && attempt < retries) {
          attempt++
          // 简单线性退避：250ms / 500ms / 750ms …
          await sleep(250 * attempt, signal)
          continue
        }
        throw err
      }
    }
  }

  /** 裸 GET：拼 URL、带 key、超时 + abort、错误分类。 */
  private async rawGet<T>(path: string, params: Record<string, string>, signal: AbortSignal): Promise<T> {
    const url = new URL(`${REST}${path}`)
    url.searchParams.set('key', this.opts.key)
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, v)
    }
    const body = await network(url, signal, this.opts.timeoutMs, res => res.json(), {}, false) as {
      status?: string; info?: string; infocode?: string; [k: string]: unknown
    }
    if (body.status === '1') {
      if (path.startsWith('v5/direction/')) body.fetchedAt = new Date().toISOString()
      return body as T
    }
    this.throwAmapError(body.infocode ?? '?', body.info ?? 'unknown')
  }

  /**
   * 把高德返回的错误码翻译成面向用户的异常（key / 配额 / 其它）。
   * @param infocode - 高德 `infocode`。
   * @param info - 高德 `info` 文案。
   */
  private throwAmapError(infocode: string, info: string): never {
    if (this.opts.key.length >= 8) info = info.replaceAll(this.opts.key, '[已隐藏]')
    // key 类型不匹配是**最常见**的用户错误，而且报错文本最没有指向性，所以单独
    // 识别并把"该申请哪种 key"直接说出来。实测高德的原文是
    // `USERKEY_PLAT_NOMATCH`（USERKEY 连写，中间没有下划线）——按
    // `USER_KEY_PLAT_NOMATCH` 去匹配会漏判，用户只看到裸的 `Amap API error
    // 10009`（见 issue #21：报告人最后只能自己试出"要选 Web 服务"）。
    if (infocode === '10009' || /USER_?KEY_PLAT_NOMATCH/i.test(info)) {
      throw new Error(
        `高德 key 类型不匹配（${infocode}: ${info}）。插件调用的是「Web 服务」API，`
        + '必须在 https://console.amap.com/dev/key/app 创建一个「Web 服务」类型的 key'
        + '（不是「Web 端(JS API)」，也不是「iOS/Android 平台」的 key），再填进插件配置。',
      )
    }
    // Key-related errors are the most common user mistake — guide them to fix it.
    if (infocode === '10001' || /INVALID_USER_KEY/i.test(info)) {
      throw new Error(`高德 key 无效或未生效（${infocode}: ${info}）。请检查插件配置中的 amapKey 是否正确，或前往 https://console.amap.com/dev/key/app 重新申请。`)
    }
    // 配额类错误：QPS 超限（10020/10021）可重试，日配额超限（10022/10023）不可。
    if (infocode === '10020' || infocode === '10021' || /QPS_HAS_EXCEEDED/i.test(info)) {
      throw new AmapQuotaError(infocode, `高德请求过于频繁（QPS 超限：${info}）。插件已自动限速排队并重试；若持续出现，可在插件配置中调低 maxQps 减少并发。`, true)
    }
    if (infocode === '10003' || infocode === '10022' || infocode === '10023' || /QUOTA_HAS_EXCEEDED/i.test(info)) {
      throw new AmapQuotaError(infocode, `高德今日配额已用尽（${infocode}: ${info}）。请明天再试，或前往 https://console.amap.com/dev/key/app 查看当前配额。`, false)
    }
    throw new Error(`Amap API error ${infocode}: ${info}`)
  }

  /**
   * 裸 GET，返回二进制（静态地图）。高德出错时返回 JSON 而不是图片，
   * 所以响应不是 image/* 就按错误体解析。
   */
  private async rawGetBytes(path: string, params: Record<string, string>, signal: AbortSignal): Promise<Uint8Array> {
    const url = new URL(`${REST}${path}`)
    url.searchParams.set('key', this.opts.key)
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, v)
    }
    const { type, bytes } = await network(url, signal, this.opts.timeoutMs, async res => ({
      type: res.headers.get('content-type') ?? '',
      bytes: new Uint8Array(await res.arrayBuffer()),
    }), { Accept: 'image/png,application/json' }, false)
    if (/image\//i.test(type)) return bytes
    let body: { infocode?: string; info?: string } = {}
    try {
      body = JSON.parse(new TextDecoder().decode(bytes)) as { infocode?: string; info?: string }
    } catch {
      // 非 JSON 也非图片：当作协议异常。
    }
    this.throwAmapError(body.infocode ?? '?', body.info ?? `unexpected content-type: ${type}`)
  }

  /**
   * 静态地图：一张**真地图** PNG，路线折线与起终点标注由高德绘制。
   *
   * 取景框**交给高德自己适配**——不传 `location`，不传 `zoom`。这里踩过
   * 一个很贵的坑：高德静态地图的 `zoom` 与标准 Web Mercator 差一级
   * （它的 12 级才等于 256px 瓦片的 13 级），于是按 Mercator 公式"算准了
   * 装得下"的 zoom 实际被放大一倍，路线溢出画布；而高德**不报错**，只是
   * 静默把整条 `paths` 丢掉——现象正是"有底图、没路线"。
   *
   * 只给 `paths`（+`markers`）时高德按外包框自适应取景，实测 0.8km 步行、
   * 20.9km 驾车、1205km 跨省、公交链各种尺度都完整居中、不裁切。
   *
   * 结果按参数缓存，同一张图不会被反复计费。
   *
   * @param line - 路线几何（GCJ-02，与高德出图坐标系一致）。
   * @param opts - 画布尺寸与是否画起终点标注。
   * @param signal - 取消信号。
   * @returns PNG 字节。
   */
  async staticMap(
    line: readonly LngLat[],
    opts: { width: number; height: number; markers?: boolean },
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    signal.throwIfAborted()
    if (line.length < 2) throw new Error('静态地图至少需要两个坐标点')
    const width = Math.max(64, Math.min(1024, Math.round(opts.width)))
    const height = Math.max(64, Math.min(1024, Math.round(opts.height)))
    const encoded = compactLine(line, 160)
    const cacheKey = `staticmap:${width}x${height}:${opts.markers !== false}:${encoded}`
    const hit = this.mapCache.get(cacheKey)
    if (hit !== undefined) return hit

    const params: Record<string, string> = { size: `${width}*${height}` }
    // 所有点重合的退化"路线"没有外包框，高德无从适配；退回定点取景。
    let minLng = Infinity
    let maxLng = -Infinity
    let minLat = Infinity
    let maxLat = -Infinity
    for (const [lng, lat] of line) {
      if (lng < minLng) minLng = lng
      if (lng > maxLng) maxLng = lng
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }
    if (maxLng - minLng < 1e-6 && maxLat - minLat < 1e-6) {
      params.location = `${line[0]![0]},${line[0]![1]}`
      params.zoom = '16'
    } else {
      // 官方格式：weight,color,transparency,fillcolor,fillTransparency:坐标;
      // （用竖线分隔是错的，实测返回 20003 UNKNOWN_ERROR）
      params.paths = `5,0x4F8CFF,1,,:${encoded}`
    }
    if (opts.markers !== false) {
      const start = line[0]!
      const end = line[line.length - 1]!
      params.markers = `mid,0x22A06B,起:${start[0]},${start[1]}|mid,0xE05C5C,终:${end[0]},${end[1]}`
    }
    return this.pending.join(cacheKey, signal, async shared => {
      const deadline = AbortSignal.timeout(this.opts.timeoutMs)
      const combined = AbortSignal.any([shared, deadline])
      try {
        await this.limiter.acquire(combined)
        const bytes = await this.rawGetBytes('v3/staticmap', params, combined)
        this.mapCache.set(cacheKey, bytes)
        return bytes
      } catch (err) {
        if (deadline.aborted) throw new Error('高德静态地图请求超时。')
        throw err
      }
    })
  }

  /**
   * Plan a route. `mode` maps to the Amap endpoint.
   * Transit requires city1/city2 (origin/destination city names).
   *
   * @param opts.waypoints - 途经点（按顺序经过）；只有 v5 驾车支持。
   * @param opts.alternatives - 是否把主方案之外的方案一并返回。
   */
  async route(
    origin: LngLat,
    destination: LngLat,
    mode: 'driving' | 'transit' | 'walking' | 'bicycling',
    opts: { city1?: string; city2?: string; waypoints?: readonly LngLat[]; alternatives?: boolean } = {},
    signal: AbortSignal,
  ): Promise<RouteResult> {
    if (mode === 'transit') {
      return this.transitRoute(origin, destination, opts, signal)
    }
    const path = `v5/direction/${mode}`
    // 途经点是**影响算路结果**的入参，必须进缓存键——否则先算无途经点、再算
    // 带途经点时会命中前者的缓存，用户看到一条没有经过途经点的路线。
    const waypointText = mode === 'driving' ? formatWaypoints(opts.waypoints) : ''
    const cacheKey = `route:${mode}:${formatLngLat(origin)}:${formatLngLat(destination)}`
      + (waypointText === '' ? '' : `:wp=${waypointText}`)
    const body = await this.request<DirectionV5Response>(
      path,
      {
        origin: formatLngLat(origin),
        destination: formatLngLat(destination),
        // v5 的途经点参数名是复数 `waypoints`（实测单数 `waypoint` 被忽略、
        // 算出来的仍是起终点直达路线，且高德不报错）。
        ...(waypointText === '' ? {} : { waypoints: waypointText }),
        // show_fields 是 v5 的必填开关：不请求就拿不到折线（几何会退化成直线）
        // 和 cost.duration（方案耗时）。这两样都是卡片要用的。
        show_fields: 'polyline,cost',
      },
      signal,
      { cache: this.routeCache, cacheKey, retries: 1 },
    )
    const paths = body.route?.paths ?? []
    const path0 = paths[0]
    if (!path0) throw new Error('高德未找到可用路线。')
    if (!Number.isFinite(Number(path0.distance)) || Number(path0.distance) < 0) throw new Error('高德路线距离无效。')
    const steps: RouteStep[] = (path0.steps ?? []).map((s) => ({
      instruction: s.instruction ?? '',
      distanceM: readStepDistance(s),
      durationS: readDuration(s),
    }))
    // 真实路线几何：高德把折线拆在每一步里，按步序拼接；缺失时只展示文字。
    // 相邻步的首尾点通常重复，交给 dedupeGeometry 去掉。
    const line: LngLat[] = []
    for (const s of path0.steps ?? []) line.push(...decodeAmapPolyline(s.polyline))
    const geometry = dedupeGeometry(line)
    // 备选方案：高德**本来就会**一次返回多条 paths（实测北京一条 9km 的路线也
    // 返回 3 条），旧代码只留 paths[0]、其余直接丢掉——于是模型问"有没有别的
    // 走法"时只能重算一遍同样的起终点，那一趟会在回合尾部多出一张重复的地图卡。
    // 只有调用方明确要备选时才填，保持"默认行为不变"。
    const alternatives = opts.alternatives === true ? readAlternatives(paths.slice(1)) : undefined
    return {
      provider: 'amap',
      fetchedAt: body.fetchedAt,
      distanceM: Number(path0.distance ?? 0),
      durationS: readDuration(path0),
      polyline: steps.map((s) => s.instruction).join(' → '),
      points: [origin, destination],
      geometry: geometry.length >= 2 ? geometry : [],
      steps,
      ...(alternatives !== undefined && alternatives.length > 0 ? { alternatives } : {}),
    }
  }

  private async transitRoute(
    origin: LngLat,
    destination: LngLat,
    opts: { city1?: string; city2?: string },
    signal: AbortSignal,
  ): Promise<RouteResult> {
    // Amap transit requires city1 (and ideally city2). If resolution failed,
    // surface a readable error instead of a bare INVALID_PARAMS.
    if (!opts.city1 || !opts.city2) {
      const missing = !opts.city1 ? 'city1(起点城市)' : 'city2(终点城市)'
      throw new Error(`公交路径规划需要 ${missing}，但城市解析失败。请改用更具体的地址，或直接提供 "lng,lat" 坐标。`)
    }
    const cacheKey = `route:transit:${formatLngLat(origin)}:${formatLngLat(destination)}:${opts.city1}:${opts.city2}`
    const body = await this.request<TransitV5Response>(
      'v5/direction/transit/integrated',
      {
        origin: formatLngLat(origin),
        destination: formatLngLat(destination),
        city1: opts.city1 ?? '',
        city2: opts.city2 ?? '',
        // v5 公交同样需要 show_fields 才返回 cost.duration（方案耗时）。
        show_fields: 'polyline,cost',
      },
      signal,
      { cache: this.routeCache, cacheKey, retries: 1 },
    )
    const transit0 = body.route.transits[0]
    if (!transit0) throw new Error('Amap returned no transit plan')
    const steps: RouteStep[] = (transit0.segments ?? []).map((seg, i) => {
      if (seg.bus?.buslines?.length) {
        const line = seg.bus.buslines[0]
        const from = line.departure_stop?.name ?? ''
        const to = line.arrival_stop?.name ?? ''
        return {
          instruction: `乘坐 ${line.name ?? '公交'}（${from} → ${to}）`,
          distanceM: 0,
          durationS: 0,
        }
      }
      if (seg.walking) {
        return {
          instruction: `步行 ${i + 1}`,
          distanceM: Number(seg.walking.distance ?? 0),
          durationS: readDuration(seg.walking),
        }
      }
      return { instruction: '换乘', distanceM: 0, durationS: 0 }
    })
    const line = dedupeGeometry(transitGeometry(transit0.segments ?? []))
    return {
      provider: 'amap',
      fetchedAt: body.fetchedAt,
      distanceM: Number(transit0.distance ?? 0),
      // v5 公交把方案耗时放在 cost.duration；旧代码只读 duration，导致
      // 公交永远显示"耗时未知"（渲染层用 durationS > 0 判断）。
      durationS: readDuration(transit0),
      polyline: steps.map((s) => s.instruction).join(' → '),
      points: [origin, destination],
      geometry: line.length >= 2 ? line : [],
      steps,
    }
  }

  /** Forward geocode: address → coordinates. */
  async geocode(address: string, signal: AbortSignal): Promise<GeocodeResult> {
    const cacheKey = `geo:${address}`
    const body = await this.request<{ geocodes: Array<{ formatted_address: string; location: string; city?: string | string[]; province?: string; district?: string; adcode?: string }> }>(
      'v3/geocode/geo',
      { address },
      signal,
      { cache: this.geoCache, cacheKey },
    )
    const first = body.geocodes?.[0]
    if (!first) throw new Error(`Amap could not geocode address: ${address}`)
    const coord = parseAmapLocation(first.location)
    if (!coord) throw new Error('高德返回了无效坐标，请换用更完整的地址。')
    const [lng, lat] = coord
    const district = optionalText(first.district)
    const adcode = optionalText(first.adcode)
    return {
      provider: 'amap',
      formatted: first.formatted_address ?? address,
      location: [lng, lat],
      city: normalizeCity(first.city, first.province),
      ...(district !== undefined ? { district } : {}),
      ...(adcode !== undefined ? { adcode } : {}),
    }
  }

  /** Reverse geocode: coordinates → address. */
  async reverseGeocode(location: LngLat, signal: AbortSignal): Promise<GeocodeResult> {
    const cacheKey = `regeo:${formatLngLat(location)}`
    const body = await this.request<{ regeocode: { formatted_address: string; addressComponent?: { city?: string | string[]; province?: string; district?: string; township?: string; adcode?: string } } }>(
      'v3/geocode/regeo',
      { location: formatLngLat(location) },
      signal,
      { cache: this.geoCache, cacheKey },
    )
    const re = body.regeocode
    if (!re) throw new Error('Amap reverse geocode returned no result')
    const comp = re.addressComponent
    const district = optionalText(comp?.district)
    const province = optionalText(comp?.province)
    const township = optionalText(comp?.township)
    const adcode = optionalText(comp?.adcode)
    return {
      provider: 'amap',
      formatted: re.formatted_address ?? formatLngLat(location),
      location,
      city: normalizeCity(comp?.city, comp?.province),
      // 可选字段缺失时整键省略：写 undefined 会让整次工具输出无法序列化。
      ...(district !== undefined ? { district } : {}),
      ...(province !== undefined ? { province } : {}),
      ...(township !== undefined ? { township } : {}),
      ...(adcode !== undefined ? { adcode } : {}),
    }
  }

  /** POI text search. */
  async poiSearch(keywords: string, opts: { region?: string; cityLimit?: boolean }, signal: AbortSignal): Promise<PoiResult[]> {
    const region = opts.region ?? ''
    const cacheKey = `poi:text:${keywords}:${region}:${opts.cityLimit ? '1' : '0'}`
    const body = await this.request<{ pois: Array<Record<string, unknown>> }>(
      'v5/place/text',
      { keywords, region, show_fields: 'business', city_limit: opts.cityLimit ? 'true' : 'false' },
      signal,
      { cache: this.poiCache, cacheKey },
    )
    return (body.pois ?? []).flatMap((p) => toPoi(p))
  }

  /** POI around search (nearest first by default). */
  async poiAround(location: LngLat, keywords: string, opts: { radiusM?: number; types?: string }, signal: AbortSignal): Promise<PoiResult[]> {
    const radius = opts.radiusM ? String(opts.radiusM) : ''
    const types = opts.types ?? ''
    const cacheKey = `poi:around:${formatLngLat(location)}:${keywords}:${radius}:${types}`
    const body = await this.request<{ pois: Array<Record<string, unknown>> }>(
      'v5/place/around',
      {
        location: formatLngLat(location),
        keywords,
        show_fields: 'business',
        radius,
        types,
      },
      signal,
      { cache: this.poiCache, cacheKey },
    )
    return (body.pois ?? []).flatMap((p) => toPoi(p, true))
  }
}

/**
 * Normalize Amap's `city` field to a plain string.
 *
 * 高德对直辖市（北京/上海/天津/重庆）的 addressComponent.city 返回空数组 []，
 * 城市名实际在 province 字段里。数组取首元素，空值回退 province。
 */
function normalizeCity(city: unknown, province?: unknown): string {
  const value = Array.isArray(city) ? city[0] : city
  if (typeof value === 'string' && value) return value
  return typeof province === 'string' && province ? province : ''
}

/**
 * 把高德的"标量或数组"字段读成一个非空字符串；空值得到 `undefined`。
 *
 * v5 对**没有值**的字段返回空数组 `[]`（不是 `""`）。工具输出 schema 把这些
 * 字段声明为 string，原样透传会让整次调用以 `value is not lossless JSON` 失败
 * （实测 issue #20：`map_poi_search` 100% 失败）。数组取首元素，空串当缺失。
 *
 * 缺失时返回 `undefined` 而不是 `''`，是为了让调用方"整键省略"——给可选字段写
 * `undefined` 同样无法无损序列化。
 *
 * @param value - 高德原始字段。
 * @returns 非空字符串，或 undefined 表示"没有值"。
 */
function optionalText(value: unknown): string | undefined {
  const first = Array.isArray(value) ? value[0] : value
  if (typeof first !== 'string') return undefined
  const trimmed = first.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * 把高德的 `"lng,lat"` 字段读成坐标；非法或缺字段得到 `undefined`。
 *
 * 旧代码直接 `p.location.split(',')`，高德偶尔不返回该字段时会抛错或产出
 * `NaN`——而 `NaN` 同样无法无损序列化。
 *
 * @param raw - 高德 `location` 字段。
 * @returns 合法坐标，或 undefined。
 */
function parseLocationField(raw: unknown): LngLat | undefined {
  return parseAmapLocation(typeof raw === 'string' ? raw : undefined)
}

/**
 * 把一条高德 POI 记录投影成 `PoiResult`；坐标缺失时返回 `[]` 以便调用方丢弃它。
 *
 * 返回数组而不是对象是为了让 `flatMap` 一行筛掉坏记录（照 issue #20 的建议）：
 * 一条没有坐标的记录对用户没有意义，但让整批结果失败更糟。
 *
 * @param p - 高德 POI 原始记录。
 * @param withDistance - 周边搜索时读 `distance`。
 * @returns 单元素数组，或空数组表示该记录不可用。
 */
function toPoi(p: Record<string, unknown>, withDistance = false): PoiResult[] {
  const location = parseLocationField(p.location)
  if (!location) return []
  const item: PoiResult = {
    // name 是必填字段：缺了也要给字符串，否则卡片与 schema 都会缺列。
    name: optionalText(p.name) ?? '',
    location,
  }
  // 可选字段"没有值"时整键省略——写成 `undefined` 会让整次输出失败。
  const type = optionalText(p.type)
  if (type !== undefined) item.type = type
  const address = optionalText(p.address)
  if (address !== undefined) item.address = address
  const business = (p.business ?? {}) as Record<string, unknown>
  const hours = optionalText(business.opentime_week) ?? optionalText(business.opentime_today)
  if (hours) item.openingHours = optionalText(business.opentime_week) ? hours : '今日 ' + hours
  for (const [key, raw] of [['rating', business.rating], ['averageCost', business.cost]] as const) {
    const n = typeof raw === 'number' ? raw : Number(optionalText(raw))
    if (Number.isFinite(n) && n > 0 && (key !== 'rating' || n <= 5)) item[key] = n
  }
  const tel = optionalText(business.tel) ?? optionalText(p.tel)
  if (tel !== undefined) item.tel = tel
  if (withDistance) {
    const distance = Number(optionalText(p.distance))
    if (Number.isFinite(distance) && distance > 0) item.distanceM = distance
  }
  return [item]
}
