import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { registerRouteTools, routeCardMeta, type MapClients } from '../src/tools/routes.js'
import { registerGeocodeTools } from '../src/tools/geocode.js'
import { registerPoiTool } from '../src/tools/poi.js'
import { AmapQuotaError } from '../src/clients/amap.js'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/**
 * 宿主在 `createSuccessResult` 里先 `snapshotJsonValue(value)`，失败就整次调用报
 * "value is not lossless JSON"——早于 schema 校验。规则等价于下面的递归检查：
 * 值非 null 且不是 object 时必须是 boolean/string/有限 number，对象的每个自持
 * 属性都要满足同一规则，数组元素同理。
 *
 * 这里不 import `@deepseek-ai/dsh-util-values`：它只是 dsh-tools 的传递依赖，
 * 不是本包的 devDependency，直接 import 等于隐式依赖未声明的包。
 *
 * @param value - 候选值。
 * @returns 是否是宿主要求的无损 JSON 值。
 */
function isLosslessJson(value: unknown): boolean {
  if (value === null) return true
  if (typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== 'object') return false
  if (Array.isArray(value)) {
    if (Reflect.ownKeys(value).length !== value.length + 1) return false
    return value.every(isLosslessJson)
  }
  return Object.values(value as Record<string, unknown>).every(isLosslessJson)
}

/** Minimal tools registry stub: captures definitions, returns disposers. */
class StubTools {
  registered = new Map<string, ToolDefinition>()
  register(def: ToolDefinition) {
    this.registered.set(def.name, def)
    return () => {
      this.registered.delete(def.name)
    }
  }
}

function makeContext(): { ctx: Context; tools: StubTools } {
  const ctx = new Context()
  const tools = new StubTools()
  ;(ctx as unknown as { tools: StubTools }).tools = tools
  return { ctx, tools }
}

const noopResolve = async (text: string): Promise<[number, number]> => {
  const m = /^(-?\d+\.?\d*),(-?\d+\.?\d*)$/.exec(text)
  if (m) return [Number(m[1]), Number(m[2])]
  throw new Error('resolve: unreachable in this test')
}

const clients: MapClients = {
  osrm: { route: async () => ({ provider: 'osrm', distanceM: 1000, durationS: 60, polyline: '', points: [], steps: [] }) } as never,
  resolve: noopResolve,
  resolveCity: async () => '',
}

describe('tool registration', () => {
  it('registers all 7 tools with the documented names', () => {
    const { ctx, tools } = makeContext()
    registerRouteTools(ctx, clients, [])
    registerGeocodeTools(ctx, {}, [])
    registerPoiTool(ctx, { resolve: noopResolve }, [])

    const names = [...tools.registered.keys()].sort()
    expect(names).toEqual([
      'map_bicycling_route',
      'map_driving_route',
      'map_geocode',
      'map_poi_search',
      'map_reverse_geocode',
      'map_transit_route',
      'map_walking_route',
    ])
  })

  it('every route tool declares the canonical output fields', () => {
    const { ctx, tools } = makeContext()
    registerRouteTools(ctx, clients, [])
    for (const name of ['map_driving_route', 'map_transit_route', 'map_walking_route', 'map_bicycling_route']) {
      const def = tools.registered.get(name)!
      expect(def.name).toBe(name)
      expect(def.description).toBeTruthy()
      // defineTool compiles the parameter DSL into JSON Schema:
      // { type: 'object', properties: { origin: {...}, destination: {...} }, ... }
      const params = def.parameters as { type?: string; properties?: Record<string, unknown>; required?: string[] }
      expect(params.type).toBe('object')
      expect(params.properties?.origin).toBeTruthy()
      expect(params.properties?.destination).toBeTruthy()
      expect(params.required).toContain('origin')
      expect(params.required).toContain('destination')
      const out = def.output.schema as { type?: string; properties?: Record<string, unknown> }
      expect(out.type).toBe('object')
      const props = out.properties ?? {}
      for (const f of ['provider', 'distanceM', 'durationS', 'steps']) {
        expect(props[f], `route tool ${name} missing output field ${f}`).toBeTruthy()
      }
    }
  })

  it('disposers unregister tools when invoked', () => {
    const { ctx, tools } = makeContext()
    const disposers: Array<() => void> = []
    registerRouteTools(ctx, clients, disposers)
    expect(tools.registered.size).toBe(4)
    for (const d of disposers) d()
    expect(tools.registered.size).toBe(0)
  })

  it('每个路线工具都声明 presentationMeta，并声明 geometry 输出字段', () => {
    const { ctx, tools } = makeContext()
    registerRouteTools(ctx, clients, [])
    for (const name of ['map_driving_route', 'map_transit_route', 'map_walking_route', 'map_bicycling_route']) {
      const def = tools.registered.get(name)!
      expect(typeof def.output.presentationMeta, `${name} 缺少 presentationMeta`).toBe('function')
      const props = (def.output.schema as { properties?: Record<string, unknown> }).properties ?? {}
      expect(props.geometry, `${name} 的 schema 缺少 geometry`).toBeTruthy()
    }
  })

  it('输出 schema 真的接受 geometry 的嵌套坐标数组（走运行时校验，不只看声明）', () => {
    const { ctx, tools } = makeContext()
    registerRouteTools(ctx, clients, [])
    const def = tools.registered.get('map_driving_route')!
    const geometry: Array<[number, number]> = []
    for (let i = 0; i < 300; i += 1) geometry.push([116 + i * 0.0001, 39 + i * 0.0001])
    const value = {
      provider: 'amap',
      distanceM: 42300,
      durationS: 2700,
      polyline: '直行 → 右转',
      steps: [{ instruction: '直行', distanceM: 100, durationS: 10 }],
      geometry,
    }
    expect(validateJsonSchemaValue(def.output.schema, value, 'value')).toEqual([])
    // 反向验证：坏几何必须被拒（证明上一条不是空转）。
    const broken = { ...value, geometry: [['a', 'b']] }
    expect(validateJsonSchemaValue(def.output.schema, broken, 'value').length).toBeGreaterThan(0)
  })
})

describe('routeCardMeta（卡片元数据投影）', () => {
  const line: Array<[number, number]> = [[116.37, 39.86], [116.6, 40.07]]

  it('投影出卡片需要的字段，首尾即起终点', () => {
    const meta = routeCardMeta({
      provider: 'amap',
      distanceM: 42300,
      durationS: 2700,
      steps: [{ instruction: 'a', distanceM: 1, durationS: 1 }],
      geometry: line,
    })
    expect(meta.v).toBe(1)
    expect(meta.kind).toBe('route')
    expect(meta.provider).toBe('amap')
    expect(meta.distanceM).toBe(42300)
    expect(meta.stepCount).toBe(1)
    expect(meta.alternatives).toBe(0)
    expect(meta.line?.[0]).toEqual([116.37, 39.86])
    expect(meta.line?.[1]).toEqual([116.6, 40.07])
  })

  it('几何不足两点时省略 line（客户端退回文本卡片）', () => {
    expect(routeCardMeta({ provider: 'amap', distanceM: 0, durationS: 0, steps: [], geometry: [] }).line).toBeUndefined()
    expect(routeCardMeta({ provider: 'amap', distanceM: 0, durationS: 0, steps: [], geometry: [[116, 39]] }).line).toBeUndefined()
    expect(routeCardMeta({ provider: 'amap', distanceM: 0, durationS: 0, steps: [] }).line).toBeUndefined()
  })

  it('未知 provider 兜底成 amap，坏数值退成 0', () => {
    const meta = routeCardMeta({
      provider: 'baidu',
      distanceM: Number.NaN,
      durationS: Number.NaN,
      steps: [{ instruction: 'a', distanceM: 0, durationS: 0 }],
      geometry: line,
    })
    expect(meta.provider).toBe('amap')
    expect(meta.distanceM).toBe(0)
    expect(meta.durationS).toBe(0)
  })

  it('长几何在投影时就被抽稀（元数据要写进会话日志）', () => {
    const long: Array<[number, number]> = []
    for (let i = 0; i < 3000; i += 1) long.push([116 + i * 0.0001, 39 + i * 0.0001])
    const meta = routeCardMeta({ provider: 'osrm', distanceM: 1, durationS: 1, steps: [], geometry: long })
    expect(meta.provider).toBe('osrm')
    expect(meta.line!.length).toBeLessThanOrEqual(200)
  })

  it('经由 defineTool 的 presentationMeta 也能跑通（真实契约）', () => {
    const { ctx, tools } = makeContext()
    registerRouteTools(ctx, clients, [])
    const def = tools.registered.get('map_driving_route')!
    const meta = def.output.presentationMeta!(
      { origin: '0,0', destination: '1,1' },
      {
        provider: 'osrm',
        distanceM: 1000,
        durationS: 60,
        steps: [{ instruction: 'a', distanceM: 1, durationS: 1 }],
        geometry: line,
      },
    )
    expect(meta).toMatchObject({ v: 1, kind: 'route', provider: 'osrm', distanceM: 1000 })
  })
})

describe('起终点可读名称（坐标入参时反查）', () => {
  const execCtx = { signal: new AbortController().signal } as never

  /** 一个路线成功的假高德客户端，附带计数用的反查。 */
  function namedClients(options: {
    reverse?: (location: [number, number]) => Promise<unknown>
    resolve?: (text: string, signal: AbortSignal) => Promise<[number, number]>
    /** 高德路线返回的分段（用于验证模型可见文本的分段呈现策略）。 */
    steps?: Array<{ instruction: string; distanceM: number; durationS: number }>
  } = {}) {
    const { ctx, tools } = makeContext()
    const clients: MapClients = {
      amap: {
        route: async () => ({
          provider: 'amap',
          distanceM: 1000,
          durationS: 600,
          polyline: '',
          points: [],
          geometry: [[116.378, 39.865], [116.6, 40.07]],
          steps: options.steps ?? [],
        }),
        reverseGeocode: options.reverse ?? (async () => { throw new Error('reverseGeocode should not be called') }),
      } as never,
      osrm: { route: async () => ({ provider: 'osrm', distanceM: 1, durationS: 1, polyline: '', points: [], geometry: [], steps: [] }) } as never,
      resolve: options.resolve ?? noopResolve,
      resolveCity: async () => '',
    }
    registerRouteTools(ctx, clients, [])
    return tools
  }

  it('坐标入参：反查并裁成可读地名，同时进入卡片 meta', async () => {
    const calls: Array<[number, number]> = []
    const tools = namedClients({
      reverse: async (location) => {
        calls.push(location)
        const north = location[1] > 40
        // 真实的 `formatted_address` 是"省市区街道+具体位置"连写。**必须带省**：
        // startsWith 从整串开头比，列表里少了"湖南省"，后面几个前缀就一个也
        // 匹配不上，整串会原样留下（这个 mock 原来省略了省，所以漏掉了该缺陷）。
        return {
          provider: 'amap',
          formatted: north
            ? '湖南省长沙市长沙县黄花镇长沙黄花国际机场'
            : '湖南省长沙市雨花区东山街道长沙南站',
          location,
          province: '湖南省',
          city: '长沙市',
          district: north ? '长沙县' : '雨花区',
          township: north ? '黄花镇' : '东山街道',
        }
      },
    })
    const def = tools.registered.get('map_driving_route')!
    const result = (await def.execute({ origin: '116.378,39.865', destination: '116.6,40.07' }, execCtx)) as {
      fromName?: string
      toName?: string
    }
    expect(result.fromName).toBe('长沙南站')
    expect(result.toName).toBe('长沙黄花国际机场')
    expect(calls).toHaveLength(2)

    const meta = def.output.presentationMeta!({ origin: '116.378,39.865', destination: '116.6,40.07' }, result as never)
    expect(meta).toMatchObject({ kind: 'route', fromName: '长沙南站', toName: '长沙黄花国际机场' })
  })

  it('模型可见文本回显解析后的起终点名称（坐标入参时标注"坐标反查"）', async () => {
    // 模型传坐标时，它自己看不到那两个坐标是哪儿——回显真名是它发现"传错起点"
    // 的唯一线索（实测：模型为补全分段而地理编码了别的路口，拿它当了起点）。
    const tools = namedClients({
      reverse: async (location) => {
        const north = location[1] > 40
        return {
          provider: 'amap',
          formatted: north
            ? '湖南省长沙市长沙县黄花镇长沙黄花国际机场'
            : '湖南省长沙市雨花区东山街道长沙南站',
          location,
          province: '湖南省',
          city: '长沙市',
          district: north ? '长沙县' : '雨花区',
          township: north ? '黄花镇' : '东山街道',
        }
      },
    })
    const def = tools.registered.get('map_driving_route')!
    const coordArgs = { origin: '116.378,39.865', destination: '116.6,40.07' }
    const coordResult = await def.execute(coordArgs, execCtx)
    const coordText = def.output.render!(coordArgs, coordResult as never).map((b) => b.text).join('\n')
    expect(coordText).toContain('起终点：长沙南站 → 长沙黄花国际机场（坐标反查）')

    // 地名入参时同样回显，但不该标"坐标反查"。
    const addressTools = namedClients({ resolve: async () => [116.378, 39.865] })
    const addressDef = addressTools.registered.get('map_driving_route')!
    const addressArgs = { origin: '长沙南站', destination: '长沙机场' }
    const addressResult = await addressDef.execute(addressArgs, execCtx)
    const addressText = addressDef.output.render!(addressArgs, addressResult as never).map((b) => b.text).join('\n')
    expect(addressText).toContain('起终点：长沙南站 → 长沙机场')
    expect(addressText).not.toContain('坐标反查')
  })

  it('工具描述说明"卡片只镜像本回合的路线调用"（模型行为契约）', () => {
    const tools = namedClients({})
    for (const name of ['map_driving_route', 'map_transit_route', 'map_walking_route', 'map_bicycling_route']) {
      const def = tools.registered.get(name)!
      expect(def.description).toContain('只镜像')
      expect(def.description).toContain('本回合')
    }
  })

  it('分段指引不再把"最后几步"藏起来（截断正是模型去算探测路线的起因）', async () => {
    // 16 步：全部给出（以前只给前 12 步 + "共 16 步"，模型为补全最后几步会自己去
    // 地理编码路口、再算一条分段路线来反推——那条探测会占掉卡片）。
    const sixteen = Array.from({ length: 16 }, (_, i) => ({ instruction: `第${i + 1}步`, distanceM: 100, durationS: 10 }))
    const shortTools = namedClients({ steps: sixteen })
    const shortDef = shortTools.registered.get('map_driving_route')!
    // 坐标入参：不触发地名解析（本测试只关心分段怎么呈现）。
    const shortArgs = { origin: '116.378,39.865', destination: '116.6,40.07' }
    const shortResult = await shortDef.execute(shortArgs, execCtx)
    const shortText = shortDef.output.render!(shortArgs, shortResult as never).map((b) => b.text).join('\n')
    expect(shortText).toContain('第16步')
    expect(shortText).not.toContain('省略')

    // 40 步：给前 16 + 省略提示 + 最后 6 步（到达段必须在）。
    const long = Array.from({ length: 40 }, (_, i) => ({ instruction: `第${i + 1}步`, distanceM: 100, durationS: 10 }))
    const longTools = namedClients({ steps: long })
    const longDef = longTools.registered.get('map_driving_route')!
    const longResult = await longDef.execute(shortArgs, execCtx)
    const longText = longDef.output.render!(shortArgs, longResult as never).map((b) => b.text).join('\n')
    expect(longText).toContain('第16步')
    expect(longText).toContain('中间省略 18 步，共 40 步')
    expect(longText).toContain('第35步')
    expect(longText).toContain('第40步')
  })

  it('地名入参：不打额外的反查请求（省配额）', async () => {
    // reverseGeocode 默认实现会抛错：被调到就说明多发了请求。
    const tools = namedClients({ resolve: async () => [116.378, 39.865] })
    const def = tools.registered.get('map_driving_route')!
    const result = (await def.execute({ origin: '北京南站', destination: '首都机场' }, execCtx)) as {
      fromName?: string
      toName?: string
    }
    expect(result.fromName).toBe('北京南站')
    expect(result.toName).toBe('首都机场')
  })

  it('反查失败不影响路线结果（退回坐标原文）', async () => {
    const tools = namedClients({ reverse: async () => { throw new Error('quota') } })
    const def = tools.registered.get('map_driving_route')!
    const result = (await def.execute({ origin: '0,0', destination: '1,1' }, execCtx)) as {
      fromName?: string
      toName?: string
      distanceM: number
    }
    expect(result.distanceM).toBe(1000)
    expect(result.fromName).toBe('0,0')
    expect(result.toName).toBe('1,1')
  })
})

describe('工具输出必须是宿主要求的无损 JSON（issue #20 的失败面）', () => {
  const execCtx = { signal: new AbortController().signal } as never

  it('map_poi_search 在 POI 字段为空数组/缺距离时仍产出合法输出', async () => {
    const { ctx, tools } = makeContext()
    // 高德 v5 的真实形状：无值字段是 []，且部分记录没有 distance。
    const amap = {
      poiSearch: async () => [
        { name: '鲁菜馆', location: [121.510731, 31.239169], type: '', address: '', tel: '' },
      ],
      poiAround: async () => [
        { name: '便利店', location: [116.47, 39.91], type: '购物', address: '', tel: '' },
      ],
    }
    registerPoiTool(ctx, { amap: amap as never, resolve: noopResolve }, [])
    const def = tools.registered.get('map_poi_search')!

    for (const args of [
      { keywords: '鲁菜', region: '上海' },
      { keywords: '便利店', location: '116.47,39.91', radiusM: 500 },
    ]) {
      const result = await def.execute(args as never, execCtx)
      expect(isLosslessJson(result), `args=${JSON.stringify(args)} 的输出必须无损`).toBe(true)
      expect(validateJsonSchemaValue(def.output.schema, result, 'value')).toEqual([])
    }
  })

  it('map_poi_search 不给没有距离的记录写 distanceM 键', async () => {
    const { ctx, tools } = makeContext()
    registerPoiTool(ctx, {
      amap: { poiAround: async () => [{ name: '便利店', location: [116.47, 39.91], type: '购物', address: '', tel: '' }] } as never,
      resolve: noopResolve,
    }, [])
    const def = tools.registered.get('map_poi_search')!

    const result = (await def.execute({ keywords: '便利店', location: '116.47,39.91' }, execCtx)) as {
      results: Array<Record<string, unknown>>
    }

    expect(Object.hasOwn(result.results[0]!, 'distanceM')).toBe(false)
  })

  it('map_geocode 在地理编码结果缺少可选字段时仍产出合法输出', async () => {
    const { ctx, tools } = makeContext()
    // 只给必填字段：古代的 city/district/adcode 缺失即 undefined。
    registerGeocodeTools(ctx, {
      amap: {
        geocode: async () => ({ provider: 'amap', formatted: '某地', location: [116.4, 39.9] }),
      } as never,
    }, [])
    const def = tools.registered.get('map_geocode')!

    const result = await def.execute({ address: '某地' }, execCtx)

    expect(isLosslessJson(result)).toBe(true)
    expect(validateJsonSchemaValue(def.output.schema, result, 'value')).toEqual([])
  })

  it('map_reverse_geocode 在 addressComponent 缺失时仍产出合法输出', async () => {
    const { ctx, tools } = makeContext()
    registerGeocodeTools(ctx, {
      amap: {
        reverseGeocode: async () => ({ provider: 'amap', formatted: '某坐标附近', location: [116.4, 39.9] }),
      } as never,
    }, [])
    const def = tools.registered.get('map_reverse_geocode')!

    const result = await def.execute({ location: '116.4,39.9' }, execCtx)

    expect(isLosslessJson(result)).toBe(true)
    expect(validateJsonSchemaValue(def.output.schema, result, 'value')).toEqual([])
  })
})

describe('map_driving_route 的途经点', () => {
  const execCtx = { signal: new AbortController().signal } as never

  /** 记录高德被调用时收到的选项。 */
  function captureClients(): { tools: ReturnType<typeof makeContext>['tools']; seen: Array<Record<string, unknown>> } {
    const { ctx, tools } = makeContext()
    const seen: Array<Record<string, unknown>> = []
    const clients: MapClients = {
      amap: {
        route: async (_o: unknown, _d: unknown, _m: unknown, opts: Record<string, unknown>) => {
          seen.push(opts)
          return {
            provider: 'amap',
            distanceM: 262334,
            durationS: 17000,
            polyline: '',
            points: [],
            geometry: [[104.39, 34.04], [104.03, 34.43], [103.19, 34.23]],
            steps: [],
          }
        },
      } as never,
      osrm: { route: async () => ({ provider: 'osrm', distanceM: 1, durationS: 1, polyline: '', points: [], geometry: [], steps: [] }) } as never,
      resolve: noopResolve,
      resolveCity: async () => '',
    }
    registerRouteTools(ctx, clients, [])
    return { tools, seen }
  }

  it('途经点真的传给了数据源，并在可见文本里回显', async () => {
    // 回归：旧代码把 args.waypoints 原样塞进返回值（还因此撞 schema），却从未
    // 传给高德——模型以为"经岷县"生效了，实际拿到的仍是起终点直达路线。
    const { tools, seen } = captureClients()
    const def = tools.registered.get('map_driving_route')!
    const args = {
      origin: '104.393385,34.047261',
      destination: '103.18962,34.23697',
      waypoints: '104.036731,34.43833',
    }

    const result = (await def.execute(args, execCtx)) as { waypoints?: string }
    expect(seen[0]!.waypoints).toEqual([[104.036731, 34.43833]])
    expect(result.waypoints).toBe('104.036731,34.43833')
    const text = def.output.render!(args, result as never).map((b) => b.text).join('\n')
    expect(text).toContain('途经点：104.036731,34.43833')
  })

  it('返回值通过输出 schema 校验（waypoints 曾因未声明让整次调用失败）', async () => {
    // 回归：schema 是 additionalProperties:false，旧代码返回 value.waypoints
    // 却没在 schema 里声明它——整次调用报 "is not a declared property"，
    // 用户一条路线都拿不到，只在过程区看到一行英文错误。
    const { tools } = captureClients()
    const def = tools.registered.get('map_driving_route')!
    const result = await def.execute({
      origin: '104.393385,34.047261',
      destination: '103.18962,34.23697',
      waypoints: '104.036731,34.43833',
    }, execCtx)

    expect(isLosslessJson(result)).toBe(true)
    expect(validateJsonSchemaValue(def.output.schema, result, 'value')).toEqual([])
  })

  it('多个途经点按顺序解析', async () => {
    const { tools, seen } = captureClients()
    const def = tools.registered.get('map_driving_route')!
    await def.execute({
      origin: '104,34',
      destination: '103,34.2',
      waypoints: '104.03,34.44; 103.6,34.2',
    }, execCtx)

    expect(seen[0]!.waypoints).toEqual([[104.03, 34.44], [103.6, 34.2]])
  })

  it('途经点不是坐标时给出可操作的中文错误，且不打任何上游请求', async () => {
    const { tools, seen } = captureClients()
    const def = tools.registered.get('map_driving_route')!

    await expect(def.execute({
      origin: '104,34',
      destination: '103,34.2',
      waypoints: '岷县',
    }, execCtx)).rejects.toThrow(/途经点.*坐标.*map_geocode/s)
    expect(seen).toHaveLength(0)
  })

  it('非驾车模式拒绝途经点（高德只有驾车支持）', async () => {
    const { tools, seen } = captureClients()
    const def = tools.registered.get('map_walking_route')!
    await expect(def.execute({ origin: '104,34', destination: '103,34.2', waypoints: '岷县' }, execCtx)).rejects.toThrow('仅驾车')
    expect(seen).toHaveLength(0)
  })

  it('禁止将高德坐标静默传给免费源', async () => {
    const { ctx, tools } = makeContext()
    const clients: MapClients = {
      amap: { route: async () => { throw new Error('boom') } } as never,
      osrm: { route: async () => ({ provider: 'osrm', distanceM: 5000, durationS: 300, polyline: '', points: [], geometry: [], steps: [] }) } as never,
      resolve: noopResolve,
      resolveCity: async () => '',
    }
    registerRouteTools(ctx, clients, [])
    const def = tools.registered.get('map_driving_route')!
    await expect(def.execute({ origin: '104,34', destination: '103,34.2', waypoints: '104.03,34.44' }, execCtx)).rejects.toThrow('坐标偏移')
  })
})

describe('route tool OSRM fallback on Amap quota errors', () => {  const execCtx = { signal: new AbortController().signal } as never

  function amapQuotaClients(): { clients: MapClients; tools: ReturnType<typeof makeContext>['tools'] } {
    const { ctx, tools } = makeContext()
    const clients: MapClients = {
      amap: {
        route: async () => { throw new AmapQuotaError('10021', 'CUQPS_HAS_EXCEEDED_THE_LIMIT', true) },
      } as never,
      osrm: {
        route: async () => ({ provider: 'osrm', distanceM: 5000, durationS: 300, polyline: '', points: [], steps: [{ instruction: 'OSRM step', distanceM: 5000, durationS: 300 }] }),
      } as never,
      resolve: noopResolve,
      resolveCity: async () => '',
    }
    registerRouteTools(ctx, clients, [])
    return { clients, tools }
  }

  it('driving falls back to OSRM when Amap hits a quota error', async () => {
    const { tools } = amapQuotaClients()
    const def = tools.registered.get('map_driving_route')!
    const result = await def.execute({ origin: '0,0', destination: '1,1' }, execCtx)
    expect((result as { provider: string }).provider).toBe('osrm')
    expect((result as { steps: Array<{ instruction: string }> }).steps[0].instruction).toBe('OSRM step')
  })

  it('transit reports a friendly message instead of falling back', async () => {
    const { tools } = amapQuotaClients()
    const def = tools.registered.get('map_transit_route')!
    // 公交没有免费兜底源：报错要含原因 + "改用驾车"这条出路。
    await expect(def.execute({ origin: '0,0', destination: '1,1' }, execCtx)).rejects.toThrow(/CUQPS_HAS_EXCEEDED|改用驾车/)
  })
})

describe('高德不可用（key 类型配错）时的降级', () => {
  const execCtx = { signal: new AbortController().signal } as never

  /**
   * 高德拒绝请求（非配额类的 key 错误），OSRM 可用。
   * issue #21 的实测：key 类型配错后连有免费兜底的驾车路线也全废，
   * 报告人看到的是 "Amap API error 10009: USERKEY_PLAT_NOMATCH" 直接抛到脸上。
   */
  function amapBrokenClients(): ReturnType<typeof makeContext>['tools'] {
    const { ctx, tools } = makeContext()
    const clients: MapClients = {
      amap: {
        route: async () => { throw new Error('高德 key 类型不匹配（10009: USERKEY_PLAT_NOMATCH）。') },
        reverseGeocode: async () => { throw new Error('高德 key 类型不匹配。') },
      } as never,
      osrm: {
        route: async () => ({ provider: 'osrm', distanceM: 5000, durationS: 300, polyline: '', points: [], steps: [{ instruction: 'OSRM step', distanceM: 5000, durationS: 300 }] }),
      } as never,
      resolve: noopResolve,
      resolveCity: async () => '',
    }
    registerRouteTools(ctx, clients, [])
    return tools
  }

  it('driving 仍然降级到 OSRM，而不是把高德错误直接抛给用户', async () => {
    const tools = amapBrokenClients()
    const def = tools.registered.get('map_driving_route')!
    const result = await def.execute({ origin: '0,0', destination: '1,1' }, execCtx)

    expect((result as { provider: string }).provider).toBe('osrm')
    expect((result as { distanceM: number }).distanceM).toBe(5000)
  })

  it('降级后的文本要提示 key 有问题（否则用户以为一切正常）', async () => {
    const tools = amapBrokenClients()
    const def = tools.registered.get('map_driving_route')!
    const args = { origin: '0,0', destination: '1,1' }
    const result = await def.execute(args, execCtx)
    const text = def.output.render!(args, result as never).map((b) => b.text).join('\n')

    expect(text).toContain('OSRM')
    expect(text).toMatch(/amapKey|高德/)
  })

  it('降级说明只摘一句话原因，不把整段 key 指引塞进去', async () => {
    const { ctx, tools } = makeContext()
    const longReason = '高德 key 类型不匹配（10009: USERKEY_PLAT_NOMATCH）。插件调用的是「Web 服务」API，'
      + '必须在 https://console.amap.com/dev/key/app 创建一个「Web 服务」类型的 key（不是「Web 端」）。'
    const clients: MapClients = {
      amap: { route: async () => { throw new Error(longReason) } } as never,
      osrm: {
        route: async () => ({ provider: 'osrm', distanceM: 5000, durationS: 300, polyline: '', points: [], steps: [] }),
      } as never,
      resolve: noopResolve,
      resolveCity: async () => '',
    }
    registerRouteTools(ctx, clients, [])
    const def = tools.registered.get('map_driving_route')!
    const args = { origin: '0,0', destination: '1,1' }
    const result = (await def.execute(args, execCtx)) as { notice?: string }

    expect(result.notice).toContain('10009')
    // 完整指引有 100+ 字；降级提示里只该留一句。
    expect(result.notice!.length).toBeLessThan(100)
    expect(result.notice).not.toContain('console.amap.com')
  })

  it('transit 没有免费兜底，但错误要带上"改用驾车"的可操作引导', async () => {
    const tools = amapBrokenClients()
    const def = tools.registered.get('map_transit_route')!
    await expect(def.execute({ origin: '0,0', destination: '1,1' }, execCtx)).rejects.toThrow(/10009|key 类型|amapKey/)
  })

  it('用户主动取消不会被降级吞掉（取消要原样抛出）', async () => {
    const { ctx, tools } = makeContext()
    const controller = new AbortController()
    let osrmCalled = false
    const clients: MapClients = {
      amap: {
        route: async () => {
          controller.abort(new Error('user cancelled'))
          throw new Error('user cancelled')
        },
      } as never,
      osrm: {
        route: async () => {
          osrmCalled = true
          return { provider: 'osrm', distanceM: 1, durationS: 1, polyline: '', points: [], steps: [] }
        },
      } as never,
      resolve: noopResolve,
      resolveCity: async () => '',
    }
    registerRouteTools(ctx, clients, [])
    const def = tools.registered.get('map_driving_route')!

    await expect(
      def.execute({ origin: '0,0', destination: '1,1' }, { signal: controller.signal } as never),
    ).rejects.toThrow(/user cancelled/)
    // 关键：降级路径不该被走到（否则用户的取消会变成一次多余的网络请求）。
    expect(osrmCalled).toBe(false)
  })
})
