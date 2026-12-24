import { afterEach, describe, expect, it, vi } from 'vitest'
import { AmapClient, AmapQuotaError } from '../src/clients/amap.js'

const noopSignal = new AbortController().signal

function mockFetchOnce(body: unknown, ok = true, status = 200) {
  const fn = vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
  } as unknown as Response)
  vi.stubGlobal('fetch', fn)
  return fn
}

afterEach(() => {
  vi.unstubAllGlobals()
})

// High maxQps so the shared instance never slows the existing one-request tests.
const client = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })

describe('AmapClient.route (driving)', () => {
  it('parses a driving route response', async () => {
    const fetchFn = mockFetchOnce({
      status: '1',
      info: 'OK',
      route: {
        paths: [
          {
            distance: '12700',
            duration: '1466',
            steps: [
              { instruction: '直行进入建国路', distance: '5000', duration: '600' },
              { instruction: '右转进入东三环', distance: '7700', duration: '866' },
            ],
          },
        ],
      },
    })

    const result = await client.route([116.397428, 39.90923], [116.403874, 39.915099], 'driving', {}, noopSignal)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    const url = String(fetchFn.mock.calls[0][0])
    expect(url).toContain('/v5/direction/driving')
    expect(url).toContain('key=test-key')
    // 回归护栏：不请求 show_fields，高德 v5 就不返回折线（几何退化成直线）
    // 也不返回 cost.duration（方案耗时变成 0）。这是实测出来的坑。
    expect(url).toContain('show_fields=polyline')
    expect(result.provider).toBe('amap')
    expect(result.distanceM).toBe(12700)
    expect(result.durationS).toBe(1466)
    expect(result.steps).toHaveLength(2)
  })

  it('解析 v5 的真实字段名（step_distance / cost.duration）', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce({
      status: '1',
      info: 'OK',
      route: {
        paths: [
          {
            distance: '67100',
            cost: { duration: '2718', tolls: '5' },
            steps: [
              { instruction: '直行', step_distance: '15', cost: { duration: '6' }, polyline: '121.5,31.5;121.51,31.51' },
              { instruction: '右转', step_distance: '1000', cost: { duration: '120' }, polyline: '121.51,31.51;121.6,31.6' },
            ],
          },
        ],
      },
    })

    const result = await local.route([121.5, 31.5], [121.6, 31.6], 'driving', {}, noopSignal)

    expect(result.distanceM).toBe(67100)
    // v5 的耗时在 cost.duration —— 旧代码读 duration，拿到的是 0。
    expect(result.durationS).toBe(2718)
    expect(result.steps[0]).toMatchObject({ distanceM: 15, durationS: 6 })
    expect(result.steps[1]).toMatchObject({ distanceM: 1000, durationS: 120 })
    expect(result.geometry).toEqual([[121.5, 31.5], [121.51, 31.51], [121.6, 31.6]])
  })

  it('从各步折线拼出真实路线几何（卡片示意图的数据源）', async () => {
    // 独立实例 + 独立坐标：共享 client 有 TTL 路线缓存，复用坐标会命中旧响应。
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce({
      status: '1',
      info: 'OK',
      route: {
        paths: [
          {
            distance: '12700',
            duration: '1466',
            steps: [
              { instruction: '直行', distance: '5000', duration: '600', polyline: '121.1,31.1;121.2,31.2' },
              // 与上一步末尾重复的点应被去重（几何首尾即起终点）。
              { instruction: '右转', distance: '7700', duration: '866', polyline: '121.2,31.2;121.3,31.35' },
            ],
          },
        ],
      },
    })

    const result = await local.route([121.1, 31.1], [121.3, 31.35], 'driving', {}, noopSignal)

    expect(result.geometry).toEqual([
      [121.1, 31.1],
      [121.2, 31.2],
      [121.3, 31.35],
    ])
  })

  it('没有折线时禁止伪造直线', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce({
      status: '1',
      info: 'OK',
      route: { paths: [{ distance: '100', duration: '10', steps: [{ instruction: '直行', distance: '100', duration: '10' }] }] },
    })

    const result = await local.route([121.4, 31.4], [121.5, 31.45], 'driving', {}, noopSignal)

    expect(result.geometry).toEqual([])
  })

  it('throws on Amap API error', async () => {
    mockFetchOnce({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001' })
    await expect(client.route([0, 0], [1, 1], 'driving', {}, noopSignal)).rejects.toThrow(/10001/)
  })

  it('throws a helpful error when the key is invalid', async () => {
    mockFetchOnce({ status: '0', info: 'INVALID_USER_KEY', infocode: '10001' })
    await expect(client.route([0, 0], [1, 1], 'driving', {}, noopSignal)).rejects.toThrow(/amapKey|console\.amap\.com/)
  })

  it('key 类型不匹配（10009 / USERKEY_PLAT_NOMATCH）要指名"要 Web 服务 key"', async () => {
    // 实测的高德原文（issue #21）是 USERKEY_PLAT_NOMATCH——比曾以为的
    // USER_KEY_PLAT_NOMATCH 少一个下划线，旧正则因此漏判，用户只看到裸错误码。
    mockFetchOnce({ status: '0', info: 'USERKEY_PLAT_NOMATCH', infocode: '10009' })
    await expect(client.route([0, 0], [1, 1], 'driving', {}, noopSignal)).rejects.toThrow(/Web 服务/)
  })
})

describe('AmapClient.route (途经点与备选方案)', () => {
  /** 两条 paths 的假响应（高德实测一条 9km 的路线也会给 3 条）。 */
  const twoPaths = {
    status: '1',
    info: 'OK',
    route: {
      paths: [
        {
          distance: '237730',
          cost: { duration: '15542' },
          steps: [{ instruction: '主方案', step_distance: '100', cost: { duration: '10' }, polyline: '104.39,34.04;103.19,34.23' }],
        },
        {
          distance: '262334',
          cost: { duration: '17000' },
          steps: [{ instruction: '备选方案', step_distance: '100', cost: { duration: '10' }, polyline: '104.39,34.04;104.03,34.43;103.19,34.23' }],
        },
      ],
    },
  }

  it('把途经点真正发给高德（参数名是复数 waypoints，进缓存键）', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    const fetchFn = mockFetchOnce(twoPaths)

    await local.route([104.393385, 34.047261], [103.18962, 34.23697], 'driving', {
      waypoints: [[104.036731, 34.43833]],
    }, noopSignal)

    const url = String(fetchFn.mock.calls[0][0])
    // 实测：单数 `waypoint` 被高德忽略且不报错，算出来的仍是起终点直达路线。
    expect(url).toContain('waypoints=104.036731%2C34.43833')
    expect(url).toContain('show_fields=polyline')
  })

  it('多个途经点按顺序用分号拼接', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    const fetchFn = mockFetchOnce(twoPaths)

    await local.route([104, 34], [103, 34.2], 'driving', {
      waypoints: [[104.03, 34.44], [103.6, 34.2]],
    }, noopSignal)

    const url = String(fetchFn.mock.calls[0][0])
    expect(decodeURIComponent(url)).toContain('waypoints=104.03,34.44;103.6,34.2')
  })

  it('途经点相同的起点终点不会命中无途经点的缓存', async () => {
    // 回归：缓存键原先只有 mode+起终点，先算直达、再算经停会拿到旧结果——
    // 用户看到一条"没经过我想去的地方"的路线。
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    const fetchFn = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => twoPaths,
    }) as unknown as Response)
    vi.stubGlobal('fetch', fetchFn)

    await local.route([110, 30], [111, 31], 'driving', {}, noopSignal)
    await local.route([110, 30], [111, 31], 'driving', { waypoints: [[110.5, 30.5]] }, noopSignal)

    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(decodeURIComponent(String(fetchFn.mock.calls[1][0]))).toContain('waypoints=110.5,30.5')
  })

  it('不要求备选时不填 alternatives（默认行为不变）', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce(twoPaths)

    const result = await local.route([104, 34], [103, 34.2], 'driving', {}, noopSignal)

    expect(result.alternatives).toBeUndefined()
    expect(result.distanceM).toBe(237730)
  })

  it('要求备选时把 paths[1..] 一并返回（旧代码直接丢掉了）', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce(twoPaths)

    const result = await local.route([104, 34], [103, 34.2], 'driving', { alternatives: true }, noopSignal)

    // 主方案不变。
    expect(result.distanceM).toBe(237730)
    expect(result.durationS).toBe(15542)
    expect(result.alternatives).toEqual([{ provider: 'amap', distanceM: 262334, durationS: 17000 }])
  })

  it('只有一条方案时 alternatives 整个键缺失（而不是空数组）', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce({
      status: '1',
      info: 'OK',
      route: { paths: [{ distance: '1000', cost: { duration: '60' }, steps: [{ instruction: '直行', polyline: '120,30;121,31' }] }] },
    })

    const result = await local.route([120, 30], [121, 31], 'driving', { alternatives: true }, noopSignal)

    expect(result.alternatives).toBeUndefined()
  })

  it('备选里缺距离的坏方案被跳过，不废掉整批', async () => {
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce({
      status: '1',
      info: 'OK',
      route: {
        paths: [
          { distance: '1000', cost: { duration: '60' }, steps: [{ instruction: '直行', polyline: '120,30;121,31' }] },
          { cost: { duration: '70' } },
          { distance: '1200', cost: { duration: '80' } },
        ],
      },
    })

    const result = await local.route([120, 30], [121, 31], 'driving', { alternatives: true }, noopSignal)

    expect(result.alternatives).toHaveLength(1)
    expect(result.alternatives![0]).toMatchObject({ distanceM: 1200, durationS: 80 })
  })
})

describe('AmapClient.route (transit geometry)', () => {
  it('拼接步行折线 + 公交线路折线 + 火车站点', async () => {
    // city1/city2 已提供 → 不再触发两次 geocode，整条路径只发一个请求。
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    mockFetchOnce({
      status: '1',
      info: 'OK',
      route: {
        transits: [
          {
            distance: '30000',
            duration: '3600',
            segments: [
              {
                walking: {
                  distance: '500',
                  duration: '400',
                  steps: [{ polyline: '116.378,39.865;116.379,39.866' }],
                },
              },
              {
                bus: {
                  buslines: [
                    {
                      name: '机场专线',
                      polyline: '116.379,39.866;116.5,40.0',
                      departure_stop: { name: '南站', location: '116.379,39.866' },
                      arrival_stop: { name: 'T3', location: '116.5,40.0' },
                    },
                  ],
                },
              },
              {
                railway: {
                  departure_stop: { name: 'T3', location: '116.5,40.0' },
                  arrival_stop: { name: 'T2', location: '116.6,40.07' },
                },
              },
            ],
          },
        ],
      },
    })

    const result = await local.route([116.378, 39.865], [116.6, 40.07], 'transit', { city1: '北京市', city2: '北京市' }, noopSignal)

    // 各段碎片按顺序拼接，相邻重复点被去重。
    expect(result.geometry).toEqual([
      [116.378, 39.865],
      [116.379, 39.866],
      [116.5, 40.0],
      [116.6, 40.07],
    ])
    expect(result.steps.map((s) => s.instruction)).toEqual([
      '步行 1',
      '乘坐 机场专线（南站 → T3）',
      '换乘',
    ])
  })
})

describe('AmapClient.staticMap（真地图图片）', () => {
  const pngResponse = (): Response => ({
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'image/png;charset=UTF-8' : null) },
    arrayBuffer: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).buffer,
  }) as unknown as Response

  /** 高德出错时返回 JSON 而不是图片（这里要带上 headers，真 fetch 一定有）。 */
  const jsonError = (body: unknown): Response => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json;charset=UTF-8' },
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer,
  }) as unknown as Response

  const line: Array<[number, number]> = [[116.378, 39.865], [116.45, 39.93], [116.6, 40.07]]

  it('按官方格式请求：paths 用逗号分隔（竖线分隔会被高德拒成 20003）', async () => {
    const fetchFn = vi.fn().mockResolvedValue(pngResponse())
    vi.stubGlobal('fetch', fetchFn)
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })

    const bytes = await local.staticMap(line, { width: 640, height: 260 }, noopSignal)

    expect(bytes.length).toBeGreaterThan(0)
    const url = decodeURIComponent(String(fetchFn.mock.calls[0][0]))
    expect(url).toContain('/v3/staticmap')
    expect(url).toContain('size=640*260')
    // weight,color,transparency,fillcolor,fillTransparency:坐标
    expect(url).toMatch(/paths=5,0x4F8CFF,1,,:/)
    expect(url).toContain('116.378,39.865;')
    // 起终点标注
    expect(url).toContain('mid,0x22A06B,起:116.378,39.865')
    expect(url).toContain('mid,0xE05C5C,终:116.6,40.07')
    // 取景框交给高德自动适配：**绝不能**自己传 location/zoom。
    // 高德静态地图的 zoom 与标准 Web Mercator 差一级，自己按 Mercator 公式
    // 算出的 zoom 会让路线溢出画布；而高德不报错，只是静默丢掉整条 paths，
    // 现象就是"有底图、没路线"。
    expect(url).not.toMatch(/[?&]location=/)
    expect(url).not.toMatch(/[?&]zoom=/)
  })

  it('退化路线（所有点重合）没有外包框可适配，退回定点取景且不传 paths', async () => {
    const fetchFn = vi.fn().mockResolvedValue(pngResponse())
    vi.stubGlobal('fetch', fetchFn)
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })

    await local.staticMap([[116.4, 39.9], [116.4, 39.9]], { width: 640, height: 260 }, noopSignal)

    const url = decodeURIComponent(String(fetchFn.mock.calls[0][0]))
    expect(url).toMatch(/[?&]location=116\.4,39\.9/)
    expect(url).toMatch(/[?&]zoom=16/)
    expect(url).not.toMatch(/[?&]paths=/)
  })

  it('按参数缓存：同一张图只请求一次', async () => {
    const fetchFn = vi.fn().mockResolvedValue(pngResponse())
    vi.stubGlobal('fetch', fetchFn)
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })

    await local.staticMap(line, { width: 640, height: 260 }, noopSignal)
    await local.staticMap(line, { width: 640, height: 260 }, noopSignal)

    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('服务端返回 JSON 错误体（非图片）时翻译成可读异常', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonError({ status: '0', info: 'INVALID_USER_KEY', infocode: '10003' })))
    const local = new AmapClient({ key: 'bad-key', timeoutMs: 5000, maxQps: 1000 })
    await expect(local.staticMap(line, { width: 640, height: 260 }, noopSignal)).rejects.toThrow(/amapKey|console\.amap\.com/)
  })

  it('配额超限归类为 AmapQuotaError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonError({ status: '0', info: 'CUQPS_HAS_EXCEEDED_THE_LIMIT', infocode: '10021' })))
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    await expect(local.staticMap(line, { width: 640, height: 260 }, noopSignal)).rejects.toBeInstanceOf(AmapQuotaError)
  })

  it('少于两个点直接拒绝（不浪费一次请求）', async () => {
    const fetchFn = vi.fn().mockResolvedValue(pngResponse())
    vi.stubGlobal('fetch', fetchFn)
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    await expect(local.staticMap([[116.4, 39.9]], { width: 640, height: 260 }, noopSignal)).rejects.toThrow(/两个坐标点/)
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('尺寸被钳制到高德限制内（64..1024）', async () => {
    const fetchFn = vi.fn().mockResolvedValue(pngResponse())
    vi.stubGlobal('fetch', fetchFn)
    const local = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    await local.staticMap(line, { width: 99999, height: 1 }, noopSignal)
    expect(String(fetchFn.mock.calls[0][0])).toContain('size=1024*64')
  })
})

describe('AmapClient.geocode', () => {
  it('parses a geocode response', async () => {
    const fetchFn = mockFetchOnce({
      status: '1',
      info: 'OK',
      geocodes: [
        {
          formatted_address: '北京市朝阳区建国路88号',
          location: '116.460929,39.909673',
          city: '北京市',
          district: '朝阳区',
          adcode: '110105',
        },
      ],
    })

    const result = await client.geocode('建国路88号', noopSignal)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(String(fetchFn.mock.calls[0][0])).toContain('/v3/geocode/geo')
    expect(result.location).toEqual([116.460929, 39.909673])
    expect(result.city).toBe('北京市')
    expect(result.district).toBe('朝阳区')
  })

  it('throws when no geocode result', async () => {
    mockFetchOnce({ status: '1', info: 'OK', geocodes: [] })
    await expect(client.geocode('不存在的地址', noopSignal)).rejects.toThrow(/could not geocode/)
  })
})

describe('AmapClient.reverseGeocode', () => {
  it('publishes province/district/township（卡片要把长地址裁成短地名）', async () => {
    const fetchFn = mockFetchOnce({
      status: '1',
      info: 'OK',
      regeocode: {
        formatted_address: '湖南省长沙市雨花区东山街道长沙南站',
        addressComponent: {
          province: '湖南省',
          city: '长沙市',
          district: '雨花区',
          township: '东山街道',
          adcode: '430111',
        },
      },
    })

    const result = await client.reverseGeocode([113.065, 28.147], noopSignal)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(String(fetchFn.mock.calls[0][0])).toContain('/v3/geocode/regeo')
    expect(result.formatted).toBe('湖南省长沙市雨花区东山街道长沙南站')
    expect(result.province).toBe('湖南省')
    expect(result.city).toBe('长沙市')
    expect(result.district).toBe('雨花区')
    expect(result.township).toBe('东山街道')
    expect(result.adcode).toBe('430111')
  })
})

describe('AmapClient.poiSearch', () => {
  it('parses POI text search results', async () => {
    const fetchFn = mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [
        { name: '中石化加油站', location: '116.47,39.91', type: '汽车服务', address: '建国路1号', tel: '010-1234' },
        { name: '中石油加油站', location: '116.48,39.92', type: '汽车服务', address: '建国路2号', tel: '010-5678' },
      ],
    })

    const results = await client.poiSearch('加油站', { region: '北京' }, noopSignal)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(String(fetchFn.mock.calls[0][0])).toContain('/v5/place/text')
    expect(results).toHaveLength(2)
    expect(results[0].name).toBe('中石化加油站')
    expect(results[0].location).toEqual([116.47, 39.91])
    expect(results[0].tel).toBe('010-1234')
  })
})

describe('AmapClient.poiAround', () => {
  it('parses around-search results with distance', async () => {
    const fetchFn = mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [
        { name: '便利店', location: '116.470001,39.910001', type: '购物', distance: '150' },
      ],
    })

    const results = await client.poiAround([116.47, 39.91], '便利店', { radiusM: 500 }, noopSignal)

    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(String(fetchFn.mock.calls[0][0])).toContain('/v5/place/around')
    expect(String(fetchFn.mock.calls[0][0])).toContain('radius=500')
    expect(results[0].distanceM).toBe(150)
  })
})

describe('POI 空值归一化（高德 v5 用 [] 表示"没有值"）', () => {
  // 这两个用例共用了 `client` 的 POI 缓存（模块级单例、按参数做键），
  // 所以每个用例都用独立实例，免得后一个拿到前一个的缓存结果。
  const fresh = () => new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })

  // 实测（issue #20）：v5 对无值字段返回 `[]` 而不是 `""`，工具输出 schema 声明
  // 它们是 string，于是整次调用以 "value is not lossless JSON" 失败。
  it('poiSearch 把 [] 归一掉：空的可选字段直接省略，而不是把数组透传出去', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [
        { name: '鲁菜馆', location: '121.510731,31.239169', type: [], address: [], tel: [] },
      ],
    })

    const results = await fresh().poiSearch('鲁菜', { region: '上海' }, noopSignal)

    expect(results).toHaveLength(1)
    expect(results[0].name).toBe('鲁菜馆')
    for (const key of ['type', 'address', 'tel']) {
      expect(Object.hasOwn(results[0], key), `空字段 ${key} 应省略而不是给 []`).toBe(false)
    }
  })

  it('有值的字段照常保留（证明上一条不是把所有字段都丢了）', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [
        { name: '中石化加油站', location: '116.47,39.91', type: '汽车服务', address: '建国路1号', tel: '010-1234' },
      ],
    })

    const results = await fresh().poiSearch('加油站', {}, noopSignal)

    expect(results[0]).toMatchObject({
      name: '中石化加油站',
      type: '汽车服务',
      address: '建国路1号',
      tel: '010-1234',
    })
  })

  it('poiAround 在没有距离时省略 distanceM（undefined 无法无损序列化）', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [
        { name: '便利店', location: '116.47,39.91', type: '购物', distance: [] },
      ],
    })

    const results = await fresh().poiAround([116.47, 39.91], '便利店', { radiusM: 500 }, noopSignal)

    expect(results).toHaveLength(1)
    // 键必须**不存在**，而不是存在且为 undefined——后者会让整次输出失败。
    expect(Object.hasOwn(results[0], 'distanceM')).toBe(false)
  })

  it('跳过坐标非法的 POI，而不是产出 NaN 坐标', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [
        { name: '没有坐标的店', location: [], type: '餐饮', address: '某路1号', tel: [] },
        { name: '正常店', location: '121.51,31.23', type: '餐饮', address: [], tel: [] },
      ],
    })

    const results = await fresh().poiSearch('餐厅', {}, noopSignal)

    expect(results).toHaveLength(1)
    expect(results.map((r) => r.name)).toEqual(['正常店'])
    expect(results[0].location).toEqual([121.51, 31.23])
  })

  it('location 不是字符串（缺字段）时同样跳过，而不是崩在 split 上', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [{ name: '缺坐标', type: '餐饮' }],
    })

    await expect(fresh().poiSearch('餐厅', {}, noopSignal)).resolves.toEqual([])
  })

  it('name 为空数组时给空字符串，而不是透传数组', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      pois: [{ name: [], location: '121.51,31.23', type: '餐饮', address: [], tel: [] }],
    })

    const results = await fresh().poiSearch('餐厅', {}, noopSignal)

    expect(results[0].name).toBe('')
  })
})
describe('地理编码的可选字段不产生 undefined', () => {
  // 与 POI 同一类问题：GeocodeResult 的可选字段缺失时值是 undefined，
  // 工具把它原样返回就触发 "value is not lossless JSON"。
  it('geocode 在 district 缺失时省略该键而不是留 undefined', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      geocodes: [{ formatted_address: '某地', location: '116.4,39.9' }],
    })

    const result = await client.geocode('某地', noopSignal)

    expect(Object.hasOwn(result, 'district')).toBe(false)
    expect(Object.hasOwn(result, 'adcode')).toBe(false)
  })

  it('reverseGeocode 在 addressComponent 缺失时同样省略可选键', async () => {
    mockFetchOnce({
      status: '1',
      info: 'OK',
      regeocode: { formatted_address: '某坐标附近' },
    })

    const result = await client.reverseGeocode([116.4, 39.9], noopSignal)

    // city 例外：它是 normalizeCity 的产物，缺失时是合法空字符串（调用方靠
    // `city ?? ''` 兜底），不会破坏无损序列化。
    expect(result.city).toBe('')
    for (const key of ['district', 'province', 'township', 'adcode']) {
      expect(Object.hasOwn(result, key), `可选字段 ${key} 不应以 undefined 存在`).toBe(false)
    }
  })
})

describe('AmapClient quota protection', () => {
  const okRoute = (distance: string, duration: string) => ({
    status: '1',
    info: 'OK',
    route: { paths: [{ distance, duration, steps: [{ instruction: '直行', distance: '100', duration: '10' }] }] },
  })

  it('classifies QPS-exceeded (10021) as a retryable quota error', async () => {
    mockFetchOnce({ status: '0', info: 'CUQPS_HAS_EXCEEDED_THE_LIMIT', infocode: '10021' })
    await expect(client.route([0, 0], [1, 1], 'driving', {}, noopSignal)).rejects.toBeInstanceOf(AmapQuotaError)
    await expect(client.route([0, 0], [1, 1], 'driving', {}, noopSignal)).rejects.toMatchObject({ retryable: true })
  })

  it('retries a retryable quota error before giving up', async () => {
    const fn = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: '0', info: 'CUQPS_HAS_EXCEEDED_THE_LIMIT', infocode: '10021' }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => okRoute('12700', '1466'),
      } as unknown as Response)
    vi.stubGlobal('fetch', fn)

    const localClient = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    const result = await localClient.route([0, 0], [1, 1], 'driving', {}, noopSignal)

    expect(fn).toHaveBeenCalledTimes(2)
    expect(result.provider).toBe('amap')
    expect(result.distanceM).toBe(12700)
  })

  it('classifies daily-quota-exceeded (10022) as non-retryable', async () => {
    mockFetchOnce({ status: '0', info: 'DAILY_QUERY_OVER_LIMIT', infocode: '10022' })
    await expect(client.route([0, 0], [1, 1], 'driving', {}, noopSignal)).rejects.toMatchObject({ retryable: false })
  })

  it('rate-limits concurrent requests to maxQps', async () => {
    const started: number[] = []
    const fn = vi.fn().mockImplementation(async () => {
      started.push(Date.now())
      return {
        ok: true,
        status: 200,
        json: async () => okRoute('1000', '100'),
      } as unknown as Response
    })
    vi.stubGlobal('fetch', fn)

    // maxQps = 20 → 50ms min interval between request starts.
    const localClient = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 20 })
    await Promise.all([
      localClient.route([0, 0], [1, 1], 'driving', {}, noopSignal),
      localClient.route([2, 2], [3, 3], 'driving', {}, noopSignal),
    ])

    expect(fn).toHaveBeenCalledTimes(2)
    expect(started).toHaveLength(2)
    expect(started[1] - started[0]).toBeGreaterThanOrEqual(40)
  })

  it('serves repeat geocodes from cache without hitting the network again', async () => {
    const fn = mockFetchOnce({
      status: '1',
      info: 'OK',
      geocodes: [
        { formatted_address: '北京市朝阳区建国路88号', location: '116.460929,39.909673', city: '北京市', adcode: '110105' },
      ],
    })

    const localClient = new AmapClient({ key: 'test-key', timeoutMs: 5000, maxQps: 1000 })
    const first = await localClient.geocode('建国路88号', noopSignal)
    const second = await localClient.geocode('建国路88号', noopSignal)

    expect(fn).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
  })
})

it('requests POI business fields and omits missing values', async () => {
  const fetcher = mockFetchOnce({ status: '1', pois: [
    {name:'甲', location:'116,39', business:{rating:'4.6',cost:'68',opentime_today:'09:00-20:00',tel:'123'}},
    {name:'乙', location:'117,39', business:{rating:[],cost:'暂无',opentime_today:[]}},
  ] })
  const [a,b] = await client.poiSearch('餐馆样本',{},noopSignal)
  expect(String(fetcher.mock.calls[0][0])).toContain('show_fields=business')
  expect(a).toMatchObject({rating:4.6,averageCost:68,openingHours:'今日 09:00-20:00',tel:'123'})
  expect(b).toEqual({name:'乙',location:[117,39]})
})
