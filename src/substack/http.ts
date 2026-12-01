// Every request to Substack goes through here, so the panel stays polite however it is used:
//   - answers are cached for a time each caller picks (a feed for minutes, categories for a day);
//   - the same URL asked twice while in flight is fetched once;
//   - at most two requests run at once, started at least 300 ms apart;
//   - a 429 (or 503) pauses everything for a minute before the next try.
// Writes (a like, a comment) take the same queue but are never cached or shared between callers,
// and never follow a redirect, so a session cookie only reaches the host it was sent to.

export type Answer = { status: number; text: string; url: string }
export type Method = 'GET' | 'POST' | 'DELETE'
export type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; method?: Method; body?: string }) => Promise<Answer>

export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const TIMEOUT_MS = 15_000
const GAP_MS = 300
const PARALLEL = 2
const BACKOFF_MS = 60_000
const KEEP = 400

export const realFetcher: Fetcher = async (url, init) => {
  const write = init.method !== undefined && init.method !== 'GET'
  const r = await fetch(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body, signal: init.signal, redirect: write ? 'manual' : 'follow' })
  return { status: r.status, text: await r.text(), url: r.url || url }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** What Substack answered, for a write it refused (its reason is in there). */
    readonly body = '',
  ) {
    super(message)
  }
}

type Kept = { at: number; answer: Answer }

export class Polite {
  private cache = new Map<string, Kept>()
  private inflight = new Map<string, Promise<Answer>>()
  private queue: (() => void)[] = []
  private running = 0
  private lastStart = 0
  private pausedUntil = 0
  /** Requests actually sent, for tests and the log. */
  sent = 0

  constructor(
    private readonly fetcher: Fetcher = realFetcher,
    private readonly now: () => number = Date.now,
    private readonly wait: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
  ) {}

  /** Text of `url`, from the cache when it is younger than `ttlMs`. `cookie` is sent but never cached apart: callers key signed-in URLs themselves. */
  async get(url: string, ttlMs: number, opts: { cookie?: string; accept?: string } = {}): Promise<Answer> {
    const key = `${opts.cookie ? 'in|' : ''}${url}`
    const kept = this.cache.get(key)
    if (kept && this.now() - kept.at < ttlMs) return kept.answer
    let p = this.inflight.get(key)
    if (!p) {
      p = this.transmit(url, opts).finally(() => this.inflight.delete(key))
      this.inflight.set(key, p)
    }
    try {
      const answer = await p
      if (answer.status >= 200 && answer.status < 300) {
        this.cache.delete(key)
        this.cache.set(key, { at: this.now(), answer })
        while (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value as string)
      }
      return answer
    } catch (err) {
      // a network failure falls back to what was kept, however old
      if (kept) return kept.answer
      throw err
    }
  }

  /** JSON of `url`; throws an HttpError on a non-2xx answer or a body that is not JSON. */
  async json(url: string, ttlMs: number, opts: { cookie?: string } = {}): Promise<unknown> {
    const a = await this.get(url, ttlMs, { ...opts, accept: 'application/json' })
    if (a.status < 200 || a.status >= 300) throw new HttpError(a.status, `Substack answered ${a.status}`)
    try {
      return JSON.parse(a.text)
    } catch {
      throw new HttpError(a.status, 'Substack did not answer with JSON')
    }
  }

  /**
   * A write: `json` sent with `method` to `url`, signed in with `cookie`. It waits its turn like a
   * read but skips the cache, and throws an HttpError on any answer but a 2xx (a redirect too).
   * Returns the answer's JSON, or null when it has none.
   */
  async write(method: Exclude<Method, 'GET'>, url: string, json: unknown, opts: { cookie: string; origin: string; referer?: string }): Promise<unknown> {
    const a = await this.transmit(url, {
      cookie: opts.cookie,
      accept: 'application/json',
      method,
      body: JSON.stringify(json ?? {}),
      extra: { 'content-type': 'application/json', origin: opts.origin, referer: opts.referer ?? `${opts.origin}/` },
    })
    if (a.status < 200 || a.status >= 300) throw new HttpError(a.status, `Substack answered ${a.status}`, a.text.slice(0, 2000))
    if (a.text.trim() === '') return null
    try {
      return JSON.parse(a.text)
    } catch {
      return null
    }
  }

  forget(prefix: string) {
    for (const k of [...this.cache.keys()]) if (k.includes(prefix)) this.cache.delete(k)
  }

  private async slot(): Promise<void> {
    if (this.running >= PARALLEL) await new Promise<void>(r => this.queue.push(r))
    this.running++
    const pause = Math.max(this.pausedUntil - this.now(), this.lastStart + GAP_MS - this.now())
    this.lastStart = Math.max(this.now(), this.lastStart + GAP_MS)
    if (pause > 0) await this.wait(pause)
  }

  private release() {
    this.running--
    this.queue.shift()?.()
  }

  private async transmit(url: string, opts: { cookie?: string; accept?: string; method?: Method; body?: string; extra?: Record<string, string> }): Promise<Answer> {
    await this.slot()
    try {
      const headers: Record<string, string> = { 'user-agent': USER_AGENT, accept: opts.accept ?? '*/*', ...opts.extra }
      if (opts.cookie) headers.cookie = opts.cookie
      this.sent++
      const init: Parameters<Fetcher>[1] = { headers, signal: AbortSignal.timeout(TIMEOUT_MS) }
      if (opts.method) init.method = opts.method
      if (opts.body !== undefined) init.body = opts.body
      const answer = await this.fetcher(url, init)
      if (answer.status === 429 || answer.status === 503) this.pausedUntil = this.now() + BACKOFF_MS
      return answer
    } finally {
      this.release()
    }
  }
}
