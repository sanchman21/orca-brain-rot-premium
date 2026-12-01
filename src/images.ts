// Images for the panel, as data URLs: plugin frames have no network, so covers, logos and the
// pictures inside a post are fetched here and handed over inline. Each goes through Substack's own
// image CDN at the width the panel shows it, which is how substack.com serves them too: one host,
// small files. Recent ones are kept in memory.

const MAX_BYTES = 700 * 1024
const KEEP = 300
const TIMEOUT_MS = 10_000
/** Well under the 1 MiB Orca allows a panel answer. */
const ANSWER_BUDGET = 900_000

export type ImageFetch = (url: string) => Promise<{ ok: boolean; type: string; bytes: Uint8Array }>

export const realImageFetch: ImageFetch = async url => {
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  return { ok: r.ok, type: r.headers.get('content-type') ?? '', bytes: new Uint8Array(await r.arrayBuffer()) }
}

/** The CDN address for an image at `width` CSS pixels (twice that, for sharp screens), or null for one that isn't a web image. */
export function cdnUrl(url: string, width: number): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const w = Math.max(40, Math.min(1456, Math.round(width * 2)))
  // already a CDN fetch: keep its source, use our size
  const m = url.match(/^https:\/\/substackcdn\.com\/image\/fetch\/[^/]+\/(https?.+)$/)
  const source = m ? decodeURIComponent(m[1]) : url
  return `https://substackcdn.com/image/fetch/w_${w},c_limit,f_webp,q_auto:good,fl_progressive:steep/${encodeURIComponent(source)}`
}

export class Images {
  private kept = new Map<string, string | null>()
  private loading = new Map<string, Promise<string | null>>()
  private running = 0
  private waiting: (() => void)[] = []

  constructor(private readonly get: ImageFetch = realImageFetch) {}

  private async load(url: string): Promise<string | null> {
    // a few at a time, so a long post does not burst the CDN
    if (this.running >= 4) await new Promise<void>(r => this.waiting.push(r))
    this.running++
    try {
      const r = await this.get(url)
      const type = r.type.split(';')[0].trim().toLowerCase()
      if (!r.ok || !type.startsWith('image/') || r.bytes.length > MAX_BYTES) return null
      return `data:${type};base64,${Buffer.from(r.bytes).toString('base64')}`
    } catch {
      return null
    } finally {
      this.running--
      this.waiting.shift()?.()
    }
  }

  async one(url: string, width: number): Promise<string | null> {
    const cdn = cdnUrl(url, width)
    if (!cdn) return null
    if (this.kept.has(cdn)) {
      const v = this.kept.get(cdn) ?? null
      this.kept.delete(cdn)
      this.kept.set(cdn, v)
      return v
    }
    let p = this.loading.get(cdn)
    if (!p) {
      p = this.load(cdn).finally(() => this.loading.delete(cdn))
      this.loading.set(cdn, p)
    }
    const v = await p
    this.kept.set(cdn, v)
    while (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value as string)
    return v
  }

  /** Several at once, stopping short of what one panel answer may hold; the panel asks again for the rest. */
  async many(urls: string[], width: number, budget = ANSWER_BUDGET): Promise<Record<string, string | null>> {
    const unique = [...new Set(urls.filter(u => typeof u === 'string'))].slice(0, 40)
    const got = await Promise.all(unique.map(async u => [u, await this.one(u, width)] as const))
    const out: Record<string, string | null> = {}
    let size = 0
    for (const [u, v] of got) {
      const cost = u.length + (v?.length ?? 4) + 8
      if (size + cost > budget) continue
      size += cost
      out[u] = v
    }
    return out
  }
}
