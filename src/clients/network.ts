import { setTimeout as wait } from 'node:timers/promises'

// Each public host shares its budget across modes and plugin reloads.
const next = new Map<string, number>()
async function pace(host: string, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted()
    const delay = (next.get(host) ?? 0) - Date.now()
    if (delay <= 0) {
      next.set(host, Date.now() + 1050)
      return
    }
    await wait(delay, undefined, { signal })
  }
}

// Keep the deadline active while reading the body, including a stalled stream.
export async function request<T>(url: URL, parent: AbortSignal, ms: number,
  consume: (response: Response) => Promise<T>, headers: Record<string, string> = {}, limited = true): Promise<T> {
  parent.throwIfAborted()
  const timer = AbortSignal.timeout(ms)
  const signal = AbortSignal.any([parent, timer])
  try {
    if (limited) await pace(url.host, signal)
    signal.throwIfAborted()
    const res = await fetch(url, { signal, headers: {
      Accept: 'application/json', 'User-Agent': 'dsh-map-tools (https://github.com/HorusJiang/dsh-map-tools)', ...headers,
    } })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const value = await consume(res)
    signal.throwIfAborted()
    return value
  } catch (err) {
    parent.throwIfAborted()
    if (timer.aborted) throw new Error('地图请求超时（' + ms + ' ms），请检查网络或增加超时时间。')
    throw err
  }
}

// One upstream call per cache key. Each caller can leave independently.
export class PendingRequests {
  private entries = new Map<string, { controller: AbortController; users: number; value: Promise<unknown> }>()

  async join<T>(key: string, signal: AbortSignal, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    let entry = this.entries.get(key)
    if (!entry) {
      const controller = new AbortController()
      entry = { controller, users: 0, value: start(controller.signal) }
      this.entries.set(key, entry)
    }
    const active = entry
    active.users++
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        signal.removeEventListener('abort', cancel)
        if (--active.users === 0) {
          this.entries.delete(key)
          active.controller.abort()
        }
      }
      const cancel = () => {
        leave()
        reject(signal.reason)
      }
      signal.addEventListener('abort', cancel, { once: true })
      active.value.then(value => {
        if (!signal.aborted) { leave(); resolve(value as T) }
      }, error => {
        if (!signal.aborted) { leave(); reject(error) }
      })
    })
  }
}
