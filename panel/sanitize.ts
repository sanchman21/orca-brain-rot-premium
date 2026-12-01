// A post's HTML made safe and quiet for the reader. Substack's body HTML carries subscribe boxes,
// share and comment buttons, paywall markers, embeds and scripts; the reader keeps only the words,
// headings, lists, quotes, code, tables and pictures, with no attribute but a link's address and a
// picture's source. Pictures keep their address in `data-src`: the panel has no network, so the
// worker fetches each one and the panel fills it in.

const KEEP = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'A', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'DEL', 'MARK', 'BLOCKQUOTE', 'UL', 'OL', 'LI',
  'FIGURE', 'FIGCAPTION', 'IMG', 'PRE', 'CODE', 'HR', 'BR', 'SUP', 'SUB', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'SMALL',
])
/** Dropped with everything inside. */
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'FORM', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SVG', 'VIDEO', 'AUDIO', 'OBJECT', 'EMBED', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'SOURCE'])
/** Substack's own furniture, by class: subscribe boxes, share and comment buttons, the paywall. */
const DROP_CLASS = /\b(subscription-widget|subscribe-widget|button-wrapper|captioned-button|paywall|community-chat|share-dialog|comments?-button|post-ufi|image-link-expand|poll-embed|install-substack-app|digest-post-embed|tweet|youtube-wrap|vimeo-wrap|spotify-wrap|apple-podcast|audio-embed|native-video|instagram|tiktok)/i

function clean(src: Element, doc: Document): Node[] {
  const out: Node[] = []
  for (const node of Array.from(src.childNodes)) {
    if (node.nodeType === 3) {
      out.push(doc.createTextNode(node.textContent ?? ''))
      continue
    }
    if (node.nodeType !== 1) continue
    const el = node as Element
    const tag = el.tagName.toUpperCase()
    if (DROP.has(tag)) continue
    if (DROP_CLASS.test(el.getAttribute('class') ?? '')) continue
    if (tag === 'A' && /\bbutton\b/.test(el.getAttribute('class') ?? '')) continue
    if (!KEEP.has(tag)) {
      // a wrapper (div, span, picture): keep what is inside
      out.push(...clean(el, doc))
      continue
    }
    const name = tag === 'H1' ? 'h2' : tag.toLowerCase()
    const copy = doc.createElement(name)
    if (tag === 'A') {
      const href = el.getAttribute('href') ?? ''
      if (/^https?:\/\//i.test(href)) copy.setAttribute('href', href)
      else if (href.startsWith('#')) copy.setAttribute('data-anchor', href.slice(1))
    }
    if (tag === 'IMG') {
      const src = el.getAttribute('src') ?? ''
      if (!/^https?:\/\//i.test(src)) continue
      copy.setAttribute('data-src', src)
      copy.setAttribute('alt', el.getAttribute('alt') ?? '')
      const w = Number(el.getAttribute('width'))
      const h = Number(el.getAttribute('height'))
      if (w > 0 && h > 0) copy.setAttribute('style', `aspect-ratio: ${w} / ${h}`)
    }
    if ((tag === 'TD' || tag === 'TH') && el.getAttribute('colspan')) copy.setAttribute('colspan', String(Number(el.getAttribute('colspan')) || 1))
    if (el.id && /^footnote/.test(el.id)) copy.id = el.id
    for (const child of clean(el, doc)) copy.appendChild(child)
    // an empty paragraph or figure left after its furniture was dropped goes too
    if ((name === 'p' || name === 'figure' || name.startsWith('h')) && copy.textContent?.trim() === '' && !copy.querySelector('img')) continue
    out.push(copy)
  }
  return out
}

/** A fragment of safe nodes from a post's body HTML. */
export function sanitize(html: string, doc: Document = document): DocumentFragment {
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const frag = doc.createDocumentFragment()
  for (const n of clean(parsed.body, doc)) frag.appendChild(n)
  return frag
}
