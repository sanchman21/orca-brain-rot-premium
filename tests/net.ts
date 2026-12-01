// A stand-in for the network: answers by URL pattern, counts what was asked, never sleeps.
import { Polite, type Answer, type Fetcher } from '../src/substack/http.ts'

export type Route = [RegExp, (url: string, cookie: string | undefined) => { status?: number; body: unknown } | Answer]

/** One request as the stand-in saw it. */
export type Asked = { url: string; cookie?: string; method: string; body: unknown; origin?: string }

export function fakeNet(routes: Route[]) {
  const asked: Asked[] = []
  const fetcher: Fetcher = async (url, init) => {
    asked.push({ url, cookie: init.headers.cookie, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null, origin: init.headers.origin })
    for (const [re, answer] of routes) {
      if (!re.test(url)) continue
      const a = answer(url, init.headers.cookie)
      if ('text' in a) return a
      return { status: a.status ?? 200, text: typeof a.body === 'string' ? a.body : JSON.stringify(a.body), url }
    }
    return { status: 404, text: 'not found', url }
  }
  let t = 1_000_000
  const http = new Polite(fetcher, () => t, async ms => void (t += ms))
  return { http, asked, advance: (ms: number) => void (t += ms) }
}

export function memoryStore() {
  const data = new Map<string, unknown>()
  return {
    data,
    get: async (k: string) => (data.has(k) ? structuredClone(data.get(k)) : null),
    set: async (k: string, v: unknown) => void data.set(k, structuredClone(v)),
  }
}
