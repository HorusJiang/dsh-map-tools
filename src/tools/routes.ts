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
  /** Optional waypoints, e.g. "116.4,39.9;116.5,39.9" (Amap driving only). */
  waypoints?: string
  /** Request alternative routes when the provider supports it. */
  alternatives?: boolean
}

/** 工具返回值里路线相关字段的签名（`render` 与 `presentationMeta` 共用）。 */
interface RouteValue {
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
    distanceM: result.distanceM,
    durationS: result.durationS,
    polyline: result.polyline,
    geometry: result.geometry,
    steps: result.steps,
    ...(names.fromName !== undefined ? { fromName: names.fromName } : {}),
    ...(names.toName !== undefined ? { toName: names.toName } : {}),
  }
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
      waypoints: { type: 'string', description: 'Optional waypoints as "lng,lat;lng,lat" (Amap driving only).' },
      alternatives: { type: 'boolean', description: 'Request alternative routes (default false).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          provider: { type: 'string' },
          distanceM: { type: 'number' },
          durationS: { type: 'number' },
          polyline: { type: 'string' },
          geometry: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' } },
          },
          fromName: { type: 'string' },
          toName: { type: 'string' },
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
        if (v.notice) lines.push(`⚠️ ${v.notice}`)
        // 回显解析后的起终点名称。坐标入参时这两个名字是**我们按坐标反查出来的**，
        // 模型自己看不到（它的参数里只有一串数字）——实测踩坑：模型为补全分段
        // 指引而地理编码了别的路口，却拿它当了起点，于是"算出来的路线"和它想讲
        // 的完全不是一条。把真名回显出来，模型和读过程区的人都能立刻发现传错。
        if (v.fromName || v.toName) {
          const reversed = parseLngLat(args.origin) !== null || parseLngLat(args.destination) !== null
          lines.push(`起终点：${v.fromName || '?'} → ${v.toName || '?'}${reversed ? '（坐标反查）' : ''}`)
        }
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
          lines.push(`另有 ${v.alternatives.length} 条备选路线：`)
          for (const a of v.alternatives) {
            const aName = a.provider === 'amap' ? '高德' : 'OSRM'
            lines.push(`  - ${aName}：${(a.distanceM / 1000).toFixed(1)} 公里 / ${mins(a.durationS)} 分钟`)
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
      let origin: LngLat
      let destination: LngLat
      try {
        origin = parseLngLat(args.origin) ?? (await clients.resolve(args.origin, exec.signal))
        destination = parseLngLat(args.destination) ?? (await clients.resolve(args.destination, exec.signal))
      } catch (err) {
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
      const [fromName, toName] = await Promise.all([
        placeLabel(args.origin, origin, clients, exec.signal),
        placeLabel(args.destination, destination, clients, exec.signal),
      ])
      const names: PlaceNames = { fromName, toName }

      // Provider priority: Amap → OSRM free fallback.
      if (clients.amap) {
        try {
          // 公交需要 city1/city2；解析失败也走同一个 catch（下面的降级/提示逻辑
          // 对"key 错"和"配额超限"是同一套处置）。
          const city1 = mode === 'transit' ? await clients.resolveCity(args.origin, exec.signal) : undefined
          const city2 = mode === 'transit' ? await clients.resolveCity(args.destination, exec.signal) : undefined
          const result = await clients.amap.route(origin, destination, mode, { city1, city2 }, exec.signal)
          const out: RouteValue & { waypoints?: string } = routeValue(result, names)
          if (args.waypoints && mode === 'driving') {
            out.waypoints = args.waypoints.split(';').map((w) => w.trim()).filter(Boolean).join(';')
          }
          return out
        } catch (err) {
          // 高德这条路走不通时，非公交模式一律降级 OSRM 免费源——不只是配额
          // 超限。实测 issue #21：key 类型配错（10009 USERKEY_PLAT_NOMATCH）时
          // 旧代码把高德的错误直接抛到脸上，连本来有免费兜底的驾车路线也全废，
          // 用户看到的只是裸错误码。降级时把原因带进可见文本，否则用户会以为
          // 一切正常、永远不知道自己的 key 是错的。
          if (exec.signal.aborted) throw err
          if (mode === 'transit') {
            // 公交没有免费兜底源，只能给可操作提示。
            throw new Error(
              `高德公交路线不可用（${errorText(err)}）。公交/地铁没有免费数据源，请修好 amapKey 后重试，`
              + '或改用驾车/步行/骑行路线（这几个会自动降级到免费源）。',
            )
          }
          const result = await clients.osrm!.route(origin, destination, osrmProfile, exec.signal)
          const out: RouteValue = routeValue(result, names)
          // 只带一句简短原因：完整的高德错误往往很长（那条 key 指引就有两行），
          // 整段塞进降级说明会让一行提示淹没后面的分段指引。
          out.notice = `高德不可用，已自动降级到开源免费路线源（${briefReason(err)}）。`
          if (args.waypoints && mode === 'driving') {
            // OSRM 不支持途经点，明确说出来而不是静默丢掉。
            out.notice += '注：免费源不支持途经点，返回的是起终点直达路线。'
          }
          return out
        }
      }

      // Fallback: OSRM (driving/walking/cycling only; no transit).
      if (mode === 'transit') {
        throw new Error('公交路线需要高德 key。请在插件配置中设置 amapKey（https://console.amap.com/dev/key/app）。')
      }
      const result = await clients.osrm!.route(origin, destination, osrmProfile, exec.signal)
      return routeValue(result, names)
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
