/** POI search tool. */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { AmapClient } from '../clients/amap.js'
import { parseLngLat } from '../types.js'

export interface PoiClients {
  amap?: AmapClient
  /** Resolve an address (or `lng,lat`) to coordinates; throws with a helpful message. */
  resolve: (text: string, signal: AbortSignal) => Promise<[number, number]>
}

export function registerPoiTool(ctx: Context, clients: PoiClients, disposers: Array<() => void> = []): void {
  disposers.push(ctx.tools.register(
    defineTool({
      isConcurrencySafe: () => true,
      name: 'map_poi_search',
      description: '搜索兴趣点（POI）：餐厅、加油站、酒店、医院等。支持按关键词搜索或按位置周边搜索。',
      parameters: {
        keywords: { type: 'string', required: true, description: '搜索关键词，如 "加油站"、"咖啡"、"北京南站"。' },
        location: {
          type: 'string',
          description: '中心点："lng,lat" 坐标或地址文本。提供后按周边搜索（默认半径 1000 米）。',
        },
        radiusM: { type: 'number', description: '周边搜索半径（米），默认 1000，最大 50000。' },
        region: { type: 'string', description: '限定城市（文本搜索时），如 "北京"。' },
        types: { type: 'string', description: 'POI 类型编码，如 "060000"（餐饮）。' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            count: { type: 'number' },
            results: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string' },
                  location: {
                    type: 'array',
                    items: { type: 'number' },
                  },
                  type: { type: 'string' },
                  address: { type: 'string' },
                  openingHours: { type: 'string' },
                  rating: { type: 'number' },
                  averageCost: { type: 'number' },
                  tel: { type: 'string' },
                  distanceM: { type: 'number' },
                },
              },
            },
          },
        },
        render: (_args, value) => {
          const v = value as {
            count: number
            results: Array<{ name: string; location: number[]; type?: string; address?: string; openingHours?: string; rating?: number; averageCost?: number; tel?: string; distanceM?: number }>
          }
          const lines = [`找到 ${v.count} 个结果（高德 GCJ-02）：`]
          for (const r of v.results.slice(0, 10)) {
            const d = r.distanceM !== undefined ? `（距中心直线约 ${Math.round(r.distanceM)} 米）` : ''
            const tel = r.tel ? ` 电话：${r.tel}` : ''
            const details = [r.openingHours, r.rating && r.rating + ' 分', r.averageCost && '人均 ¥' + r.averageCost].filter(Boolean).join(' · ')
            lines.push(`- ${r.name}${d}${r.type ? ` [${r.type}]` : ''}${r.address ? ` ${r.address}` : ''}${tel}${details ? " · " + details : ""}`)
          }
          if (v.results.length > 10) lines.push(`- …（还有 ${v.results.length - 10} 个）`)
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      async execute(args: { keywords: string; location?: string; radiusM?: number; region?: string; types?: string }, exec: ToolRunContext) {
        exec.signal.throwIfAborted()
        if (!clients.amap) throw new Error('POI 搜索需要配置高德 amapKey。申请：https://console.amap.com/dev/key/app')
        let results
        if (args.location) {
          const center = parseLngLat(args.location) ?? (await clients.resolve(args.location, exec.signal))
          results = await clients.amap.poiAround(center, args.keywords, {
            radiusM: args.radiusM ?? 1000,
            types: args.types,
          }, exec.signal)
        } else {
          results = await clients.amap.poiSearch(args.keywords, { region: args.region, cityLimit: !!args.region }, exec.signal)
        }
        // 只写有值的键：给可选字段赋 `undefined` 会让整次输出以
        // "value is not lossless JSON" 失败（宿主在 schema 校验前先做无损快照）。
        return {
          count: results.length,
          results: results.map((r) => ({
            name: r.name,
            location: r.location,
            ...(r.type !== undefined ? { type: r.type } : {}),
            ...(r.address !== undefined ? { address: r.address } : {}),
            ...(r.openingHours ? { openingHours: r.openingHours } : {}),
            ...(r.rating ? { rating: r.rating } : {}),
            ...(r.averageCost ? { averageCost: r.averageCost } : {}),
            ...(r.tel !== undefined ? { tel: r.tel } : {}),
            ...(typeof r.distanceM === 'number' ? { distanceM: r.distanceM } : {}),
          })),
        }
      },
    }),
  ))
}
