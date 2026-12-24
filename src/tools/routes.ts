/** Route planning tools: driving / transit / walking / bicycling. */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { AmapClient } from '../clients/amap.js'
import type { OsrmClient } from '../clients/osrm.js'
import type { LngLat, RouteResult } from '../types.js'
import { parseLngLat } from '../types.js'
import { simplifyGeometry, shortPlaceName } from '../geo.js'

/** Shared runtime handle handed to every tool (built by the plugin entry). */
export interface MapClients {
  amap?: AmapClient
  osrm?: OsrmClient
  /** Resolve an address (or `lng,lat`) to coordinates; throws with a helpful message. */
  resolve: (text: string, signal: AbortSignal) => Promise<LngLat>
  /** Resolve the city name for a point (transit queries need city1/city2). */
  resolveCity: (text: string, signal: AbortSignal) => Promise<string>
}

interface RouteArgs {
  origin: string
  destination: string
  /** Optional waypoints, e.g. "116.4,39.9;116.5,39.9" (driving only). */
  waypoints?: string
  /** Request alternative routes when the provider supports it. */
  coordinateSystem?: string
  alternatives?: boolean
}

/** 工具返回值里路线相关字段的签名（`render` 与 `presentationMeta` 共用）。 */
interface RouteValue {
  fetchedAt?: string
  coordinateSystem?: string
  mode?: string
  stops?: LngLat[]
  provider: string
  distanceM: number
  durationS: number
  polyline?: string
  /** 真实路线几何（`[lng, lat]`），仅用于派生 UI 卡片，不进入模型可见文本。 */
  geometry?: LngLat[]
  /** 起点/终点的人类可读名称（坐标入参时反查得到），同样只给卡片用。 */
  fromName?: string
  toName?: string
  steps: Array<{ instruction: string; distanceM: number; durationS: number }>
  alternatives?: Array<{ provider: string; distanceM: number; durationS: number }>
  /** 实际生效的途经点（回显给模型确认，卡片的几何已经经过它们）。 */
  waypoints?: string
  /** 降级说明（例如"高德不可用，已降级到免费源"）；正常结果没有这个键。 */
  notice?: string
}

/**
 * 持久化给 UI 卡片的路线摘要（`output.presentationMeta` 的产物）。
 *
 * 只放"模型可见文本无法无损表达、且重放时必须还原"的事实：
 * 抽稀后的几何（首尾即起终点）、距离、耗时、分段数、备选条数，
 * 以及起终点的可读名称。具体怎么画是客户端卡片的事，这里不出现任何
 * 布局/样式字段。
 */
export type RouteCardMeta = {
  /** 元数据版本：客户端遇到不认识的版本应降级为纯文本。 */
  v: 1
  /** 卡片类型判别字段。 */
  kind: 'route'
  stops?: LngLat[]
  notice?: string
  coordinateSystem?: string
  provider: 'amap' | 'osrm'
  distanceM: number
  durationS: number
  /** 分段数（分段指引的条数）。 */
  stepCount: number
  /** 备选路线条数。 */
  alternatives: number
  /** 抽稀后的路线几何 `[lng, lat]`，首尾即起点/终点；不足 2 点时省略。 */
  line?: LngLat[]
  /** 可读的起点名（坐标入参时由反查得到；调用方传的是地名时就是原文）。 */
  fromName?: string
  /** 可读的终点名。 */
  toName?: string
}

/**
 * 把工具返回值投影成卡片元数据（纯函数，可单测）。
 *
 * 上游数据不可信（重放的是历史日志），所以每个字段都做窄化；
 * 几何不足两个点时**省略** `line` 而不是报错——客户端会因此退回文本卡片。
 * @param value - 已通过 schema 校验的工具返回值。
 * @returns 卡片元数据。
 */
export function routeCardMeta(value: RouteValue): RouteCardMeta {
  const line = simplifyGeometry(Array.isArray(value.geometry) ? value.geometry : [])
  return {
    v: 1,
    kind: 'route',
    ...(value.stops ? { stops: value.stops } : {}),
    ...(value.notice ? { notice: value.notice } : {}),
    ...(value.coordinateSystem ? { coordinateSystem: value.coordinateSystem } : {}),
    provider: value.provider === 'osrm' ? 'osrm' : 'amap',
    distanceM: Number.isFinite(value.distanceM) ? value.distanceM : 0,
    durationS: Number.isFinite(value.durationS) ? value.durationS : 0,
    stepCount: Array.isArray(value.steps) ? value.steps.length : 0,
    alternatives: Array.isArray(value.alternatives) ? value.alternatives.length : 0,
    ...(line.length >= 2 ? { line } : {}),
    ...(typeof value.fromName === 'string' && value.fromName !== '' ? { fromName: value.fromName } : {}),
    ...(typeof value.toName === 'string' && value.toName !== '' ? { toName: value.toName } : {}),
  }
}

/** 起终点名称（三个返回点共用）。 */
interface PlaceNames {
  fromName?: string
  toName?: string
}

/**
 * 把任意抛出值收成一句可读文本（降级说明里要引用原因）。
 * @param err - 捕获到的异常。
 * @returns 错误消息；非 Error 值退成字符串化结果。
 */
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 从高德错误里摘出"一句话原因"，用于降级说明。
 *
 * 完整的 key 指引有两行长，塞进降级提示会把分段指引挤下去；这里只取
 * 错误码 + 首个句号之前的部分（`高德 key 类型不匹配（10009: …）。` → 保留到句号）。
 *
 * @param err - 捕获到的异常。
 * @returns 简短原因（不超过一句）。
 */
function briefReason(err: unknown): string {
  const text = errorText(err)
  const stop = text.indexOf('。')
  const first = stop > 0 ? text.slice(0, stop) : text
  return first.length > 60 ? `${first.slice(0, 60)}…` : first
}

/** 统一拼装工具返回值：三个返回点（高德/降级 OSRM/纯 OSRM）共用一份。 */
function routeValue(result: RouteResult, names: PlaceNames = {}): RouteValue {
  return {
    provider: result.provider,
    ...(result.fetchedAt ? { fetchedAt: result.fetchedAt } : {}),
    coordinateSystem: result.provider === 'amap' ? 'GCJ-02' : 'WGS84',
    distanceM: result.distanceM,
    durationS: result.durationS,
    polyline: result.polyline,
    geometry: result.geometry ?? [],
    steps: result.steps,
    // 备选只在数据源真的给出来时出现；空数组整键省略，免得模型看见"另有 0 条"。
    ...(Array.isArray(result.alternatives) && result.alternatives.length > 0
      ? { alternatives: result.alternatives }
      : {}),
    ...(names.fromName !== undefined ? { fromName: names.fromName } : {}),
    ...(names.toName !== undefined ? { toName: names.toName } : {}),
  }
}

/**
 * 解析 `waypoints` 入参（`"lng,lat;lng,lat"`）。
 *
 * 途经点只接受坐标：高德 v5 的 `waypoints` 只吃 `"lng,lat"`，而这里的工具
 * 参数里同时可能出现地名与坐标，逐个解析地名会额外消耗地理编码配额。所以
 * 含非坐标片段时**明确报错**，而不是悄悄丢掉——被静默丢弃的途经点会让用户
 * 拿到一条"没经过我想去的地方"的路线，还全然不知。
 *
 * @param raw - 原始参数；为空表示没有途经点。
 * @returns 途经点坐标（按顺序）。
 * @throws 任一一段不是 `"lng,lat"` 时抛出面向用户的中文错误。
 */
function parseWaypoints(raw: string | undefined): LngLat[] {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  const points: LngLat[] = []
  for (const chunk of raw.split(';')) {
    const text = chunk.trim()
    if (text === '') continue
    const point = parseLngLat(text)
    if (point === null) {
      throw new Error(
        `途经点 "${text}" 不是 "lng,lat" 坐标。途经点只支持坐标写法（可用 map_geocode 先把地名换成坐标），`
        + '例如 waypoints="116.397428,39.90923;116.437428,39.95923"。',
      )
    }
    points.push(point)
  }
  return points
}

/**
 * 途经点在模型可见文本里的回显文案（`"116.397,39.909 → 116.437,39.959"`）。
 * @param points - 已生效的途经点。
 * @returns 回显文本；没有途经点时为空串。
 */
function waypointsText(points: readonly LngLat[]): string {
  return points.map((point) => `${point[0]},${point[1]}`).join(' → ')
}

/**
 * 给一个端点算"给卡片看的名字"。
 *
 * 参数本身是地名时直接用它（不打任何请求）；参数是坐标时反查一次，
 * 把"北京市丰台区北京南站"裁成"北京南站"。反查是**尽力而为**：没有
 * 高德 key、配额超限、或任何异常都退回坐标原文，绝不让卡片因此失败。
 *
 * @param text - 用户/模型传入的原始参数。
 * @param coord - 已解析出的坐标（起终点几何的首尾）。
 * @param clients - 运行时客户端集合。
 * @param signal - 取消信号。
 * @returns 可读名称。
 */
async function placeLabel(
  text: string,
  coord: LngLat,
  clients: MapClients,
  signal: AbortSignal,
): Promise<string> {
  if (parseLngLat(text) === null) return text
  if (!clients.amap) return text
  try {
    const r = await clients.amap.reverseGeocode(coord, signal)
    // **省也要剥**：高德 `formatted_address` 是"省市区街道+具体位置"连写，
    // 第一个前缀就是"湖南省"，列表里没有它，后面几个前缀就一个也匹配不上
    // （startsWith 从整串开头比），整串会原样留下——卡片抬头就会变成
    // "湖南省长沙市雨花区东山街道长沙南站"。街道（township）同理，
    // 不剥会得到"右安门街道北京南站"这种半成品。
    const short = shortPlaceName(r.formatted, [r.province, r.city, r.district, r.township])
    return short === '' ? text : short
  } catch {
    signal.throwIfAborted()
    return text
  }
}

function routeTool(
  name: string,
  description: string,
  mode: 'driving' | 'transit' | 'walking' | 'bicycling',
  clients: MapClients,
) {
  const osrmProfile = mode === 'walking' ? 'walking' : mode === 'bicycling' ? 'cycling' : 'driving'
  return defineTool({
    isConcurrencySafe: () => true,
    name,
    // 卡片语义是模型必须知道的：Web 界面里"最终答案下方的地图卡"**只镜像本回合**
    // 的路线调用。实测踩坑：模型为补全主路线被截断的分段，在回答回合里顺手算了
    // 一段"别的路口 → 终点"的核对路线，结果卡片画的是那段核对、正文讲的却是主
    // 路线。这里把规则说清楚，模型要么在本回合重算主路线，要么至少知道自己刚才
    // 那次调用会占掉卡片。
    description: `${description} 注意：Web 卡片的路线图只镜像**本回合**的路线调用（本回合算几条就画几条，含为核对细节而算的分段）；回答如果引用更早回合的路线，请在本回合用相同起终点再调用一次。`,
    parameters: {
      origin: { type: 'string', required: true, description: 'Start point: an address, or "lng,lat" coordinates.' },
      destination: { type: 'string', required: true, description: 'End point: an address, or "lng,lat" coordinates.' },
      coordinateSystem: { type: 'string', description: 'Coordinate inputs including waypoints: WGS84 (use free routing) or GCJ-02 (Amap). Defaults to active provider.' },
      waypoints: { type: 'string', description: 'Optional waypoints as "lng,lat;lng,lat" (Amap driving only).' },
      alternatives: { type: 'boolean', description: 'Request alternative routes (default false).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          provider: { type: 'string' },
          mode: { type: 'string' },
          coordinateSystem: { type: 'string' },
          fetchedAt: { type: 'string' },
          stops: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
          distanceM: { type: 'number' },
          durationS: { type: 'number' },
          polyline: { type: 'string' },
          geometry: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' } },
          },
          fromName: { type: 'string' },
          toName: { type: 'string' },
          // 途经点回显。**必须在这里声明**：输出 schema 是 additionalProperties:
          // false，工具一旦返回一个没声明的键，整次调用就以 `"value.waypoints"
          // is not a declared property` 失败——用户拿不到任何路线，只看到一行
          // 关于 schema 的英文错误。
          waypoints: { type: 'string' },
          notice: { type: 'string' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                instruction: { type: 'string' },
                distanceM: { type: 'number' },
                durationS: { type: 'number' },
              },
            },
          },
          alternatives: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                provider: { type: 'string' },
                distanceM: { type: 'number' },
                durationS: { type: 'number' },
                steps: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      instruction: { type: 'string' },
                      distanceM: { type: 'number' },
                      durationS: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (args, value) => {
        const v = value as RouteValue
        const mins = (s: number) => Math.round(s / 60)
        const providerName = v.provider === 'amap' ? '高德' : 'OSRM'
        const distanceText = v.distanceM >= 1000 ? `${(v.distanceM / 1000).toFixed(1)} 公里` : `${v.distanceM} 米`
        // Amap v5 transit returns no duration field — report it as unknown.
        const durationText = v.durationS > 0 ? `，约 ${mins(v.durationS)} 分钟` : ''
        const lines = [
          `${providerName} 路线：${distanceText}${durationText}`,
        ]
        // 降级说明放在最前面几行：用户（和模型）必须知道这条不是高德算的，
        // 往往也意味着 amapKey 需要修。
        const labels: Record<string, string> = { driving: '驾车', walking: '步行', bicycling: '骑行', transit: '公交' }
        if (v.coordinateSystem) lines.push([labels[mode], v.coordinateSystem, v.provider === 'osrm' ? '估算耗时，不含实时路况 · © OpenStreetMap contributors' : '高德规划'].join(' · '))
        if (v.fetchedAt) lines.push('数据获取时间 ' + v.fetchedAt + (v.provider === 'amap' ? '，未核实实时路况' : ''))
        if (v.mode === 'transit') lines.push('公交换乘连线仅作示意。')
        if (args.alternatives && !v.alternatives?.length) lines.push('数据源未提供其他方案。')
        if (v.notice) lines.push(`⚠️ ${v.notice}`)
        // 回显解析后的起终点名称。坐标入参时这两个名字是**我们按坐标反查出来的**，
        // 模型自己看不到（它的参数里只有一串数字）——实测踩坑：模型为补全分段
        // 指引而地理编码了别的路口，却拿它当了起点，于是"算出来的路线"和它想讲
        // 的完全不是一条。把真名回显出来，模型和读过程区的人都能立刻发现传错。
        if (v.fromName || v.toName) {
          const reversed = (parseLngLat(args.origin) !== null && v.fromName !== args.origin) || (parseLngLat(args.destination) !== null && v.toName !== args.destination)
          lines.push(`起终点：${v.fromName || '?'} → ${v.toName || '?'}${reversed ? '（坐标反查）' : ''}`)
        }
        // 途经点回显：模型传了这一步却没在文本里看到它，就会以为参数被忽略，
        // 于是再发一次同样的调用——实测那次"宕昌→扎尕那（经岷县）"正是如此。
        if (v.waypoints) lines.push(`途经点：${v.waypoints}`)
        // 分段指引：以前固定只给前 12 步、再加一句"共 N 步"。实测这条截断**就是**
        // 一连串问题的起因——模型想回答"最后几步怎么进景区大门"，手里却只有前 12 步，
        // 于是自己去地理编码路口、再算一条分段路线来反推；那条探测路线把卡片占掉，
        // 用户看到的地图就变成了另一条路线（正文讲主路线、地图画探测）。
        // 现在给足：≤24 步全给；更长则给前 16 步 + 省略提示 + **最后 6 步**
        // （到达段永远在，模型没有理由再去补算）。
        const STEP_MAX = 24
        const STEP_HEAD = 16
        const STEP_TAIL = 6
        if (v.steps.length <= STEP_MAX) {
          for (const s of v.steps) lines.push(`- ${s.instruction}`)
        } else {
          for (const s of v.steps.slice(0, STEP_HEAD)) lines.push(`- ${s.instruction}`)
          lines.push(`- …（中间省略 ${v.steps.length - STEP_HEAD - STEP_TAIL} 步，共 ${v.steps.length} 步）`)
          for (const s of v.steps.slice(v.steps.length - STEP_TAIL)) lines.push(`- ${s.instruction}`)
        }
        if (v.alternatives?.length) {
          // 备选是"同样的起终点、数据源另外给的两条走法"。旧代码只留 paths[0]，
          // 把高德一次就返回好的备选全丢了，模型想比较就只好再调一次同样的
          // 起终点——那趟调用会在回合尾部多出一张重复的地图卡。
          lines.push(`另有 ${v.alternatives.length} 条备选方案（同样的起终点，仅供参考）：`)
          for (const a of v.alternatives) {
            const aName = a.provider === 'amap' ? '高德' : 'OSRM'
            const aDur = a.durationS > 0 ? ` / ${mins(a.durationS)} 分钟` : ''
            lines.push(`  - ${aName}：${(a.distanceM / 1000).toFixed(1)} 公里${aDur}`)
          }
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
      // 卡片数据：抽稀后的几何 + 距离/耗时/分段数，随会话日志持久化，
      // 由客户端 client/client.js 注册的同名 toolview 读取（内置 Web 客户端
      // 不消费 presentCall/presentResult，UI 走 tool.call.toolview 槽位）。
      presentationMeta: (_args, value) => routeCardMeta(value as RouteValue),
    },
    async execute(args: RouteArgs, exec: ToolRunContext) {
      exec.signal.throwIfAborted()
      const crs = args.coordinateSystem ?? (clients.amap ? 'GCJ-02' : 'WGS84')
      if (crs !== 'WGS84' && crs !== 'GCJ-02') throw new Error('请指定 WGS84 或 GCJ-02。')
      const useAmap = crs === 'GCJ-02'
      if (useAmap && !clients.amap) throw new Error('GCJ-02 坐标需要高德 Web 服务 Key，免费源请提供 WGS84 坐标。')
      if (!useAmap && clients.amap && (!parseLngLat(args.origin) || !parseLngLat(args.destination))) {
        throw new Error('WGS84 路线请同时提供起终点坐标，不能混用高德地名解析结果。')
      }
      if (mode !== 'driving' && args.waypoints?.trim()) throw new Error('仅驾车支持途经点，请分段规划。')
      let origin: LngLat
      let destination: LngLat
      // 途经点先解析：它是纯参数校验，不通过就不该再耗任何一次上游请求。
      const waypoints = mode === 'driving' ? parseWaypoints(args.waypoints) : []
      if (waypoints.length > 16) throw new Error('最多支持 16 个途经点。')
      try {
        origin = parseLngLat(args.origin) ?? (await clients.resolve(args.origin, exec.signal))
        destination = parseLngLat(args.destination) ?? (await clients.resolve(args.destination, exec.signal))
      } catch (err) {
        exec.signal.throwIfAborted()
        // 地址解析阶段失败：没有坐标就无从降级（OSRM 也要坐标），所以只能把
        // 高德的原因讲清楚，并给出"直接给坐标"这条出路。key 配错（10009）这类
        // 错误同样落在这里——裸抛错误码对用户没有意义。
        throw new Error(
          `无法解析起点/终点（${errorText(err)}）。请检查 amapKey 是否为「Web 服务」类型的 key`
          + '（https://console.amap.com/dev/key/app），或直接提供 "lng,lat" 坐标。',
        )
      }

      // 起终点名称：模型常常先用 map_geocode 把地名换成坐标再调路线工具，
      // 那样参数里就只剩坐标。坐标入参时反查一次，卡片才显示得出地名。
      // （地名入参不打任何额外请求；反查失败退回原文。）
      const [fromName, toName] = !useAmap ? [args.origin, args.destination] : await Promise.all([
        placeLabel(args.origin, origin, clients, exec.signal),
        placeLabel(args.destination, destination, clients, exec.signal),
      ])
      const names: PlaceNames = { fromName, toName }

      const stops = [origin, ...waypoints, destination]
      function finish(result: RouteResult): RouteValue {
        exec.signal.throwIfAborted()
        return { ...routeValue(result, names), mode, stops,
          ...(waypoints.length ? { waypoints: waypointsText(waypoints) } : {}) }
      }
      let notice = ''
      if (useAmap && clients.amap) {
        try {
          // 公交需要 city1/city2；解析失败也走同一个 catch（下面的降级/提示逻辑
          // 对"key 错"和"配额超限"是同一套处置）。
          const city1 = mode === 'transit' ? await clients.resolveCity(args.origin, exec.signal) : undefined
          const city2 = mode === 'transit' ? await clients.resolveCity(args.destination, exec.signal) : undefined
          const result = await clients.amap.route(
            origin,
            destination,
            mode,
            { city1, city2, waypoints, alternatives: args.alternatives === true },
            exec.signal,
          )
          return finish(result)
        } catch (err) {
          exec.signal.throwIfAborted()
          if (mode === 'transit') {
            // 公交没有免费兜底源，只能给可操作提示。
            throw new Error(
              `高德公交路线不可用（${errorText(err)}）。公交/地铁没有免费数据源，请修好 amapKey 后重试，`
              + '或改用驾车/步行/骑行路线并提供 WGS84 坐标。',
            )
          }
          // Never reinterpret GCJ-02 as WGS84 in the potential offset region.
          if (stops.some(([lng, lat]) => lng >= 72 && lng <= 138 && lat >= 0 && lat <= 56)) {
            throw new Error(briefReason(err) + ' 为避免坐标偏移，已停止降级。请提供 WGS84 坐标并指定 coordinateSystem=WGS84，或修复高德配置。')
          }
          notice = '高德不可用，已自动降级到开源免费路线源（' + briefReason(err) + '）。'
        }
      }
      if (mode === 'transit') throw new Error('公交路线需要高德 Web 服务 amapKey 和 GCJ-02 坐标或地址（https://console.amap.com/dev/key/app）。')
      exec.signal.throwIfAborted()
      let result: RouteResult
      try {
        result = await clients.osrm!.route(origin, destination, osrmProfile, exec.signal, waypoints)
      } catch (err) {
        exec.signal.throwIfAborted()
        if (!notice) throw err
        throw new Error(notice + '免费路线也不可用：' + errorText(err))
      }
      return { ...finish(result), ...(notice ? { notice } : {}) }
    },
  })
}

export function registerRouteTools(ctx: Context, clients: MapClients, disposers: Array<() => void> = []): void {
  disposers.push(ctx.tools.register(
    routeTool(
      'map_driving_route',
      '规划驾车路线，返回距离、预计耗时和分段指引。起点/终点支持地址或 "lng,lat" 坐标。',
      'driving',
      clients,
    ),
  ))
  disposers.push(ctx.tools.register(
    routeTool(
      'map_transit_route',
      '规划公交/地铁换乘路线（需配置高德 amapKey），返回距离、耗时和多段换乘指引。',
      'transit',
      clients,
    ),
  ))
  disposers.push(ctx.tools.register(
    routeTool(
      'map_walking_route',
      '规划步行路线，返回距离、预计耗时和分段指引。',
      'walking',
      clients,
    ),
  ))
  disposers.push(ctx.tools.register(
    routeTool(
      'map_bicycling_route',
      '规划骑行路线，返回距离、预计耗时和分段指引。',
      'bicycling',
      clients,
    ),
  ))
}
