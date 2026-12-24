/**
 * Loopback settings-card route for dsh-map-tools.
 *
 * GET  /dsh-map-tools/config            → non-secret summary (has-amap-key, …)
 * GET  /dsh-map-tools/config?open=true  → open the config file in the editor
 * POST /dsh-map-tools/config            → apply a provider/key/timeout patch
 *
 * Same-origin loopback only (mirrors dsh's own /api fence and the modlens
 * pattern); the two halves of the card read/write a real file.
 */

import type { Context } from '@deepseek-ai/cordis'
import { spawn } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { AmapClient } from './clients/amap.js'
import { readConfig, configSummary, applyConfig, configPath, configFileExists } from './config-file.js'

/** localhost, ::1, or anything in 127/8 — matching dsh's own /api fence. */
function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '::1' || hostname === '127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(hostname)
}

/** Refuse cross-origin and non-loopback requests (the route answers same-origin loopback only). */
export function isTrustedRequest(req: IncomingMessage): boolean {
  const host = req.headers?.host
  if (typeof host !== 'string' || host === '') return false
  let hostUrl: URL
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (!isLoopbackHost(hostUrl.hostname)) return false
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers?.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

/** Open the config file in the OS default editor. */
function openConfigFile(): void {
  const file = configPath()
  const [command, args] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '', file]]
    : process.platform === 'darwin'
      ? ['open', [file]]
      : ['xdg-open', [file]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore' })
  child.unref()
}

/**
 * Register the settings-card route under the web server, when one exists.
 *
 * @param ctx - plugin context.
 * @param reload - rebuild the tools after the card saves (the file write alone
 *   never reaches the registered tool instances; without this the new provider
 *   or key only takes effect on the next plugin reload).
 */
export function installConfigRoute(ctx: Context, reload: () => void = () => {}, defaults: { amapKey?: string; timeoutMs?: number; maxQps?: number } = {}): void {
  const fn = ctx.inject as unknown as (
    deps: string[],
    callback: (scope: {
      webServer: { register: (route: {
        kind: 'exact'
        path: string
        handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
      }) => () => void }
      effect: (setup: () => () => void) => void
    }) => void,
  ) => unknown
  fn(['webServer'], (scope) => {
    // register() 的返回值是**唯一的**撤销手段（webserver 的 exact 表里同路径
    // 重复注册会抛 "duplicate route"，它不是 effect 自动托管的）。所以必须把它
    // 挂到 effect 上：否则卸载后旧处理器留在表里，而重载时新注册撞重复报错——
    // 那个错误落在 inject 子作用域内被静默吞掉，路由就永远停在上一个版本
    // （现象：热替换后工具是新的、回环路由还是旧的）。
    scope.effect(() => scope.webServer.register({
      kind: 'exact',
      path: '/dsh-map-tools/config',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        const send = (status: number, body: unknown): void => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        }
        if (!isTrustedRequest(req)) {
          send(403, { error: 'request refused: this route answers same-origin loopback only' })
          return
        }
        if (req.method === 'GET') {
          try {
            const summary = configSummary()
            const wantsOpen = new URL(req.url ?? '/', 'http://localhost').searchParams.has('open')
            if (wantsOpen && !configFileExists()) {
              applyConfig({})
            }
            if (wantsOpen) openConfigFile()
            send(200, { ...summary, configPath: configPath() })
          } catch (error) {
            send(409, { error: String((error as Error)?.message ?? error) })
          }
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405).end()
          return
        }
        try {
          const chunks: Buffer[] = []
          let total = 0
          for await (const chunk of req) {
            total += chunk.length
            if (total > 64 * 1024) {
              send(413, { error: 'config payload too large' })
              req.destroy()
              return
            }
            chunks.push(chunk)
          }
          const patch = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
          if (patch.action === 'testKey') {
            const saved = readConfig()
            const key = (typeof patch.amapKey === 'string' && patch.amapKey.trim()) || saved.amapKey || defaults.amapKey
            if (!key) return send(400, { error: '请先粘贴高德「Web 服务」Key。' })
            const client = new AmapClient({ key, timeoutMs: saved.timeoutMs ?? defaults.timeoutMs ?? 10000,
              maxQps: saved.maxQps ?? defaults.maxQps })
            const controller = new AbortController()
            res.once?.('close', () => controller.abort())
            const signal = controller.signal
            const checks: string[] = []
            const points: [[number, number], [number, number]] = [[116.397428,39.90923],[116.434,39.914]]
            const probes = [
              ['地理编码', () => client.geocode('北京市天安门', signal)],
              ['驾车规划', () => client.route(points[0], points[1], 'driving', {}, signal)],
              ['静态地图', () => client.staticMap(points, { width: 128, height: 96 }, signal)],
            ] as const
            for (const [label, probe] of probes) {
              try {
                await probe()
                checks.push(label + '通过')
              } catch (error) {
                if (signal.aborted) return
                // Never return a raw network exception, URL or upstream message.
                const reason = error instanceof Error ? error.message : ''
                const code = reason.match(/\b1\d{4}\b/)?.[0]
                const hints: Record<string, string> = {
                  '10001': 'Key 无效，请检查复制内容或等待新 Key 生效。',
                  '10002': '服务不可用，请检查该接口是否已开通。',
                  '10005': '请检查高德控制台中的出口 IP 白名单。',
                  '10006': '请检查绑定域名。', '10007': '请检查数字签名设置。',
                  '10009': '平台不匹配，请创建「Web 服务」Key。',
                  '10012': '权限不足，请在高德控制台检查授权。',
                }
                const hint = /配额/.test(reason) ? '今日配额用尽，请次日重试。'
                  : /频繁|10004/.test(reason) ? '请求过于频繁，请稍后再试。'
                  : /超时/.test(reason) ? '请求超时，请检查网络或增加超时时间。'
                  : code ? hints[code] ?? '请检查接口权限和配额。' : '请求失败，请检查网络及高德服务状态。'
                checks.push(label + '未通过' + (code ? '（' + code + '）' : '') + '，' + hint)
                return send(200, { ok: false, checks })
              }
            }
            return send(200, { ok: true, checks })
          }
          applyConfig({
            provider: patch.provider as 'amap' | 'osm' | undefined,
            amapKey: patch.amapKey as string | undefined,
            timeoutMs: typeof patch.timeoutMs === 'number' ? patch.timeoutMs : undefined,
          })
          send(200, configSummary())
          // Rebuild the tool instances so the saved provider/key/timeout is
          // live immediately (the card tells the user "工具已重建").
          reload()
        } catch (error) {
          send(400, { error: String((error as Error)?.message ?? error) })
        }
      },
    }))
  })
}
