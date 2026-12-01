// Brain Rot Premium's panel: four tabs of posts and a reader that slides over them.
//   - For You, Explore, Following and Saved each ask the worker once when opened, then draw from
//     what they got until refreshed (the worker keeps Substack's answers cached as well);
//   - For You and Explore are batches: scrolling near the end loads the next page, and a refresh
//     brings a new batch of posts not shown before;
//   - the settings (the sliders by the account button) say whether paid posts show;
//   - the search box filters the list on screen as you type; Enter asks Substack;
//   - a post opens in the reader: the worker fetches it, the panel cleans its HTML (./sanitize.ts)
//     and asks the worker for its pictures, which the panel can't fetch itself;
//   - how long the reader stays on a post is sent back, and feeds For You when it is made here;
//   - under a post, its likes and comments: the thread loads when scrolled to, a page at a time,
//     and signed in, likes, comments and replies show at once and are put back if Substack refuses;
//   - Orca throws this frame away when another panel or bot takes the sidebar, so the tab, the open
//     post and where both it and the list were scrolled are kept in storage and put back (./view.ts).
// The panel is the same in every workspace and chat: nothing here reads which one is on screen.
import type { BrpArticle, BrpCard, BrpCategory, BrpComment, BrpExplore, BrpExploreMode, BrpFeed, BrpFollowing, BrpLibrary, BrpLiked, BrpLogin, BrpPub, BrpRestacked, BrpSaved, BrpSettings, BrpThread } from 'orca'
import { ago, cardFromUrl, clean, initials, longDate, matches, progress, readTime } from './format.ts'
import { sanitize } from './sanitize.ts'
import { appendPage, findComment, insertComment, likeComment, plural, postingAs, removeComment, replaceComment, restackingAs, undoingAs } from './thread.ts'
import { type Anchor, type Block, type Tab, TABS, ViewStore, anchorAt, scrollFor } from './view.ts'

const KEY = { tab: 'ui:tab', category: 'ui:category', exploreMode: 'ui:exploreMode' }
/** What each tab last drew, kept so the panel paints at once when it opens and refreshes behind. */
const SNAP = { foryou: 'snap:foryou', following: 'snap:following', saved: 'snap:saved', categories: 'snap:categories', explore: (id: number, mode: BrpExploreMode) => `snap:explore:${id}:${mode}` }
const keep = (key: string, value: unknown) => void orca.storage.set(key, value as never).catch(() => {})
/** A post the reader stayed on this long counts as read. */
const READ_AFTER_MS = 20_000
/** For You and Following refresh by themselves after this long, when their tab is opened. */
const STALE_MS = 15 * 60_000
/** The next page of a batch loads when the list is scrolled this close to its end. */
const MORE_WITHIN_PX = 900

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const main = $('main')

// ---------- building DOM without HTML strings ----------

type Kids = (Node | string | null | undefined | false)[]
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | number | boolean | undefined> = {}, ...kids: Kids): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue
    if (k === 'class') el.className = String(v)
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.append(k)
  return el
}

const SVG_NS = 'http://www.w3.org/2000/svg'
function icon(paths: string, extra = ''): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('class', `ico ${extra}`.trim())
  for (const d of paths.split('|')) {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    if (d.startsWith('M4 2.5h8v11') || d.startsWith('M8 2.5l1.6') || d.startsWith('M8 13.2')) p.setAttribute('class', 'fillable')
    svg.append(p)
  }
  return svg
}
const ICON = {
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6|M13 2.5V5h-2.5',
  save: 'M4 2.5h8v11L8 10.8 4 13.5z',
  check: 'M3.5 8.5l3 3 6-7',
  star: 'M8 2.5l1.6 3.4 3.7.4-2.8 2.5.8 3.7L8 10.6l-3.3 1.9.8-3.7-2.8-2.5 3.7-.4z',
  plus: 'M8 3.5v9M3.5 8h9',
  mail: 'M2.5 4h11v8h-11z|M2.5 4.5L8 9l5.5-4.5',
  open: 'M9 2.5h4.5V7|M13.5 2.5L7.5 8.5|M11.5 9.5v3.5h-9v-9H6',
  heart: 'M8 13.2C5 11.2 2.5 9 2.5 6.3 2.5 4.6 3.8 3.3 5.4 3.3c1.1 0 2 .6 2.6 1.5.6-.9 1.5-1.5 2.6-1.5 1.6 0 2.9 1.3 2.9 3 0 2.7-2.5 4.9-5.5 6.9z',
  comment: 'M2.5 3.5h11v7.5h-6.5l-3 2.5v-2.5h-1.5z',
  restack: 'M2.5 7V5.5a2 2 0 0 1 2-2h8|M10.5 1.5l2 2-2 2|M13.5 9v1.5a2 2 0 0 1-2 2h-8|M5.5 14.5l-2-2 2-2',
}

/** A large line drawing for an empty list. */
function emptyArt(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 48 48')
  svg.innerHTML =
    '<defs><linearGradient id="eg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--a1)"/><stop offset=".55" style="stop-color:var(--a2)"/><stop offset="1" style="stop-color:var(--a3)"/></linearGradient></defs>' +
    '<rect x="9" y="6" width="26" height="34" rx="3" fill="none" stroke="url(#eg)" stroke-width="2"/>' +
    '<path d="M15 14h14M15 20h14M15 26h9" stroke="url(#eg)" stroke-width="2" stroke-linecap="round"/>' +
    '<circle cx="34" cy="34" r="7" fill="none" stroke="url(#eg)" stroke-width="2"/><path d="M39 39l4 4" stroke="url(#eg)" stroke-width="2" stroke-linecap="round"/>'
  return svg
}

// ---------- talking to the worker ----------

async function ask<T>(name: string, input: unknown, timeoutMs = 60_000): Promise<T> {
  return (await orca.plugin.request(name as never, input as never, { timeoutMs })) as T
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
function toast(text: string) {
  const t = $('toast')
  t.textContent = text
  t.classList.add('show')
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600)
}
const why = (err: unknown) => (err instanceof Error ? err.message : String(err))
const failed = (what: string, err: unknown) => toast(`${what}: ${why(err)}`)

// ---------- images, fetched by the worker ----------

const imageCache = new Map<string, string | null>()
let imageQueue: { url: string; width: number; el: HTMLImageElement }[] = []
let imageTimer: ReturnType<typeof setTimeout> | null = null

function loadImage(el: HTMLImageElement, url: string, width: number) {
  const key = `${width}|${url}`
  if (imageCache.has(key)) {
    const v = imageCache.get(key)
    if (v) show(el, v)
    return
  }
  imageQueue.push({ url, width, el })
  if (!imageTimer) imageTimer = setTimeout(flushImages, 30)
}

function show(el: HTMLImageElement, src: string) {
  el.onload = () => el.classList.add('in')
  el.src = src
}

async function flushImages() {
  imageTimer = null
  const batch = imageQueue
  imageQueue = []
  const byWidth = new Map<number, typeof batch>()
  for (const b of batch) byWidth.set(b.width, [...(byWidth.get(b.width) ?? []), b])
  for (const [width, items] of byWidth) {
    for (let i = 0; i < items.length; i += 12) {
      const chunk = items.slice(i, i + 12)
      try {
        const { images } = await ask<{ images: Record<string, string | null> }>('brp.images', { urls: [...new Set(chunk.map(c => c.url))], width }, 30_000)
        for (const c of chunk) {
          if (!(c.url in images)) continue
          imageCache.set(`${width}|${c.url}`, images[c.url])
          const v = images[c.url]
          if (v) show(c.el, v)
          else c.el.remove()
        }
      } catch {
        // a picture that would not load just stays blank
      }
    }
  }
}

// ---------- state ----------

let tab: Tab = 'foryou'
let lib: BrpLibrary = { saved: [], read: {}, follows: [] }
let login: BrpLogin = { state: 'out', who: null, note: null }
let feed: BrpFeed | null = null
let following: BrpFollowing | null = null
/** The Saved tab: Substack's saves and the bookmarks kept here, from the worker. */
let saved: BrpSaved | null = null
let categories: BrpCategory[] = []
let categoryId: number | null = null
let exploreMode: BrpExploreMode = 'trending'
/** Explore batches by category and mode. */
const explores = new Map<string, BrpExplore>()
const exKey = (id: number, mode: BrpExploreMode) => `${id}:${mode}`
let settings: BrpSettings = { includePaid: false }
let searchResults: { q: string; cards: BrpCard[]; note: string | null } | null = null
let filter = ''
const loading = new Set<string>()

const savedKeys = () => new Set([...lib.saved, ...(saved?.cards ?? [])].map(c => c.key))
const followed = (pub: BrpPub) => lib.follows.some(p => p.base === pub.base) || (following?.rows.some(r => r.subscribed && r.pub.base === pub.base) ?? false)

// ---------- the header ----------

function drawAccount() {
  const b = $('account')
  b.dataset.state = login.state
  $('account-text').textContent = login.state === 'in' ? (login.who ? clean(login.who).split(' ')[0] : 'Signed in') : login.state === 'waiting' ? 'Waiting...' : 'Sign in'
  b.title = login.state === 'in' ? 'Signed in to Substack. Click to sign out.' : login.state === 'waiting' ? 'Finish signing in in the Orca browser tab. Click to bring it back, or to open a new one if it was closed.' : 'Sign in to Substack for your own feed and subscriptions'
  watchLogin()
}

let signOutArmed = false
$('account').addEventListener('click', async () => {
  try {
    if (login.state === 'in') {
      // a second click within a few seconds signs out
      if (!signOutArmed) {
        signOutArmed = true
        $('account-text').textContent = 'Sign out?'
        setTimeout(() => {
          signOutArmed = false
          drawAccount()
        }, 3000)
        return
      }
      signOutArmed = false
      login = await ask<BrpLogin>('brp.login', { action: 'logout' })
      toast('Signed out. The session cookie is forgotten.')
      feed = null
      following = null
      saved = null
      if (talk) talk.canWrite = false
      restackAsk = null
      drawEngage()
      drawTalk()
    } else {
      login = await ask<BrpLogin>('brp.login', { action: 'start' })
      if (login.note) toast(login.note)
    }
    drawAccount()
    draw()
  } catch (err) {
    failed('Sign in', err)
  }
})

// While waiting, the worker is asked now and then where the sign-in stands, so a missed event or a
// restarted worker can never leave the button on "Waiting...".
let loginWatch: ReturnType<typeof setInterval> | null = null
function watchLogin() {
  if (login.state === 'waiting' && !loginWatch) {
    loginWatch = setInterval(() => {
      ask<BrpLogin>('brp.login', { action: 'status' }, 15_000)
        .then(s => {
          if (s.state !== login.state) tookLogin(s)
        })
        .catch(() => null)
    }, 10_000)
  } else if (login.state !== 'waiting' && loginWatch) {
    clearInterval(loginWatch)
    loginWatch = null
  }
}

orca.plugin.on('brp.login' as never, ((state: BrpLogin) => tookLogin(state)) as never)

function tookLogin(state: BrpLogin) {
  const was = login.state
  login = state
  drawAccount()
  if (state.state === 'in' && was !== 'in') {
    toast('Signed in to Substack')
    feed = null
    following = null
    saved = null
    if (tab === 'foryou' || tab === 'following' || tab === 'saved') draw()
    // the open post's thread is read again signed in: hearts, and what can be written, change
    if (art && talk) void loadTalk(true)
  } else if (state.state === 'out' && (state.note || was === 'waiting')) toast(state.note ?? "Sign-in didn't finish. Try again.")
  if (state.state !== 'in' && talk) {
    talk.canWrite = false
    reviewing = null
    replyTo = null
  }
  if (state.state !== 'in') restackAsk = null
  drawEngage()
  drawTalk()
}

// ---------- settings ----------

const settingsPop = $('settings-pop')
const paidBox = $<HTMLInputElement>('set-paid')

function drawSettings() {
  paidBox.checked = settings.includePaid
}

$('settings').addEventListener('click', e => {
  e.stopPropagation()
  settingsPop.hidden = !settingsPop.hidden
  $('settings').setAttribute('aria-expanded', String(!settingsPop.hidden))
})
document.addEventListener('click', e => {
  if (!settingsPop.hidden && !settingsPop.contains(e.target as Node)) {
    settingsPop.hidden = true
    $('settings').setAttribute('aria-expanded', 'false')
  }
})
paidBox.addEventListener('change', async () => {
  try {
    settings = await ask<BrpSettings>('brp.settings', { includePaid: paidBox.checked })
    toast(settings.includePaid ? 'Paid posts will show in recommendations' : 'Paid posts are hidden everywhere')
    // what is on screen was picked under the old setting: every list asks again
    following = null
    searchResults = null
    void loadFeed(true)
    explores.clear()
    if (categoryId !== null) {
      void loadExplore(categoryId, exploreMode, true)
    }
    draw(false)
  } catch (err) {
    paidBox.checked = settings.includePaid
    failed('Settings', err)
  }
})

function moveInk() {
  const btn = document.querySelector<HTMLElement>(`nav button[data-tab="${tab}"]`)
  const ink = $('ink')
  if (!btn) return
  ink.style.width = `${btn.offsetWidth * 0.5}px`
  ink.style.transform = `translateX(${btn.offsetLeft + btn.offsetWidth * 0.25}px)`
}

for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
  b.addEventListener('click', () => setTab(b.dataset.tab as Tab))
}

function setTab(next: Tab) {
  if (!TABS.includes(next)) return
  tab = next
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab))
  moveInk()
  searchResults = null
  pendingList = null
  void orca.storage.set(KEY.tab, tab).catch(() => {})
  draw()
  main.scrollTop = 0
  listAt = null
  saveView()
}

new ResizeObserver(moveInk).observe(document.body)

// search: typing filters what is on screen; Enter asks Substack
const q = $<HTMLInputElement>('q')
let filterTimer: ReturnType<typeof setTimeout> | null = null
q.addEventListener('input', () => {
  $('q-clear').hidden = q.value === ''
  if (filterTimer) clearTimeout(filterTimer)
  filterTimer = setTimeout(() => {
    filter = q.value.trim()
    if (filter === '') searchResults = null
    draw()
  }, 120)
})
q.addEventListener('keydown', async e => {
  if (e.key === 'Escape') {
    clearSearch()
    return
  }
  if (e.key !== 'Enter') return
  pendingList = null
  void runSearch(q.value.trim())
})
async function runSearch(text: string) {
  if (text.length < 2) return
  filter = ''
  searchResults = { q: text, cards: [], note: null }
  loading.add('search')
  saveView()
  draw()
  try {
    const r = await ask<{ cards: BrpCard[]; note: string | null }>('brp.search', { q: text })
    if (searchResults?.q === text) searchResults = { q: text, ...r }
  } catch (err) {
    failed('Search', err)
  } finally {
    loading.delete('search')
    draw()
  }
}
function clearSearch() {
  q.value = ''
  filter = ''
  searchResults = null
  $('q-clear').hidden = true
  pendingList = null
  saveView()
  draw()
}
$('q-clear').addEventListener('click', clearSearch)

// ---------- lists ----------

function skeleton(n = 5): HTMLElement {
  const wrap = h('div')
  for (let i = 0; i < n; i++) {
    const lines = h('div', { style: 'flex:1;display:flex;flex-direction:column;gap:6px;background:none;animation:none' }, h('div', { style: 'height:9px;width:35%' }), h('div', { style: 'height:13px;width:92%' }), h('div', { style: 'height:13px;width:70%' }), h('div', { style: 'height:9px;width:45%' }))
    wrap.append(h('div', { class: 'skel', style: `opacity:${1 - i * 0.15}` }, lines, h('div', { style: 'width:68px;height:68px;border-radius:8px' })))
  }
  return wrap
}

function empty(title: string, text: string, action?: { label: string; run: () => void }): HTMLElement {
  const btn = action ? h('button', { class: 'btn primary', style: 'margin-top:12px' }, action.label) : null
  btn?.addEventListener('click', action!.run)
  return h('div', { class: 'empty' }, emptyArt(), h('b', {}, title), h('div', {}, text), btn)
}

function logo(pub: BrpPub, size = 30): HTMLElement {
  const box = h('div', { class: 'logo', style: `width:${size}px;height:${size}px` }, initials(pub.name))
  if (pub.logo) {
    const img = h('img', { alt: '' })
    box.textContent = ''
    box.append(img)
    loadImage(img, pub.logo, size)
  }
  return box
}

function iconButton(paths: string, title: string, pressed: boolean | null, run: (e: MouseEvent) => void): HTMLButtonElement {
  const b = h('button', { class: 'iconbtn', title, 'aria-label': title }, icon(paths))
  if (pressed !== null) b.setAttribute('aria-pressed', String(pressed))
  b.addEventListener('click', e => {
    e.stopPropagation()
    run(e)
  })
  return b
}

function cardEl(card: BrpCard, i: number, now: number): HTMLElement {
  const isRead = card.key in lib.read
  const isSaved = savedKeys().has(card.key)
  const meta = [ago(card.date, now), readTime(card.words)].filter(Boolean).join(' · ')
  const thumb = card.cover ? h('div', { class: 'thumb' }, h('img', { alt: '' })) : null
  const el = h(
    'li',
    { class: `card${isRead ? ' read' : ''}`, tabindex: 0, style: `--i:${Math.min(i, 14)}`, 'data-key': card.key },
    h(
      'div',
      { class: 'body' },
      h('div', { class: 'pub' }, h('i', { class: 'read-dot', title: 'Unread' }), h('b', {}, clean(card.pub.name)), card.author && clean(card.author) !== clean(card.pub.name) ? h('span', {}, `by ${clean(card.author)}`) : null),
      h('h3', {}, clean(card.title)),
      card.subtitle ? h('p', {}, card.subtitle) : null,
      h('div', { class: 'meta' }, card.paid ? h('span', { class: 'tag' }, 'paid') : null, meta),
    ),
    thumb,
    h(
      'div',
      { class: 'acts' },
      iconButton(ICON.save, isSaved ? 'Remove from Saved' : 'Save for later', isSaved, () => void mark(card, { saved: !isSaved })),
      iconButton(ICON.check, isRead ? 'Mark unread' : 'Mark read', isRead, () => void mark(card, { read: !isRead })),
    ),
  )
  if (thumb && card.cover) loadImage(thumb.querySelector('img') as HTMLImageElement, card.cover, 68)
  el.addEventListener('click', () => void openReader(card))
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') void openReader(card)
  })
  return el
}

function cardList(cards: BrpCard[]): HTMLElement {
  const now = Date.now()
  const shown = filter ? cards.filter(c => matches(c, filter)) : cards
  if (shown.length === 0 && filter) return empty('Nothing here matches', `Press Enter to search all of Substack for "${filter}".`)
  return h('ul', { class: 'cards' }, ...shown.map((c, i) => cardEl(c, i, now)))
}

async function mark(card: BrpCard, change: { read?: boolean; saved?: boolean }) {
  try {
    const got = await ask<BrpLibrary & { note?: string | null }>('brp.mark', { card, ...change })
    lib = { saved: got.saved, read: got.read, follows: got.follows }
    if (change.saved !== undefined) {
      const rest = saved?.cards.filter(c => c.key !== card.key) ?? []
      if (saved) saved = { ...saved, cards: change.saved ? [card, ...rest] : rest }
      toast(got.note ?? (change.saved ? 'Saved for later' : 'Removed from Saved'))
    }
    draw(false)
    drawReaderButtons()
  } catch (err) {
    failed('Could not save that', err)
  }
}

async function follow(pub: BrpPub, on: boolean) {
  try {
    lib = await ask<BrpLibrary>('brp.follow', { pub, on })
    toast(on ? `Following ${clean(pub.name)}` : `Unfollowed ${clean(pub.name)}`)
    following = null
    draw(false)
    drawReaderButtons()
  } catch (err) {
    failed('Could not follow', err)
  }
}

async function subscribe(pub: BrpPub) {
  try {
    const r = await ask<{ opened: boolean; note: string | null }>('brp.subscribe', { pub })
    toast(r.opened ? `Opened ${clean(pub.name)}'s subscribe page in Orca's browser` : (r.note ?? 'Could not open the subscribe page'))
  } catch (err) {
    failed('Could not subscribe', err)
  }
}

function refreshButton(key: string, run: () => void): HTMLButtonElement {
  const b = iconButton(ICON.refresh, 'Refresh', null, run)
  if (loading.has(key)) b.classList.add('spin')
  return b
}

// ---------- the tabs ----------

const SOURCE_TEXT = { substack: 'Your Substack feed', local: 'Picked here', popular: 'Trending on Substack' } as const

/** A refresh pressed while For You was already loading (say, the load on opening): it runs next. */
let feedRefreshPending = false

async function loadFeed(refresh: boolean, more = false) {
  if (loading.has('foryou') || loading.has('foryou:more')) {
    if (refresh) feedRefreshPending = true
    return
  }
  const key = more ? 'foryou:more' : 'foryou'
  loading.add(key)
  if (feed) draw(false)
  const before = feed?.cards.map(c => c.key).join('\n') ?? null
  let toTop = false
  try {
    feed = await ask<BrpFeed>('brp.foryou', { refresh, more }, 90_000)
    keep(SNAP.foryou, feed)
    if (refresh && before === feed.cards.map(c => c.key).join('\n')) toast('Nothing new to show yet. Try again in a while.')
    else toTop = refresh
  } catch (err) {
    failed('For You', err)
  } finally {
    loading.delete(key)
    if (tab === 'foryou') {
      draw(false)
      if (toTop) main.scrollTop = 0
    }
  }
  if (feedRefreshPending) {
    feedRefreshPending = false
    void loadFeed(true)
  }
}

function drawForYou(view: HTMLElement) {
  if (!feed || Date.now() - feed.at > STALE_MS) void loadFeed(false)
  if (!feed) {
    view.append(skeleton())
    return
  }
  view.append(
    h(
      'div',
      { class: 'bar' },
      h('span', { class: 'pill', 'data-source': feed.source, title: feed.source === 'local' ? 'Made in this panel from what you read and the newsletters they recommend' : '' }, h('i'), SOURCE_TEXT[feed.source]),
      h('span', { class: 'grow' }),
      refreshButton('foryou', () => void loadFeed(true)),
    ),
  )
  if (feed.note) {
    const note = h('div', { class: 'note' }, feed.note, ' ')
    if (login.state !== 'in' && feed.source !== 'substack') {
      const b = h('button', {}, 'Sign in for your own feed')
      b.addEventListener('click', () => $('account').click())
      note.append(b)
    }
    view.append(note)
  }
  view.append(feed.cards.length ? cardList(feed.cards) : empty('Nothing to read yet', 'Substack sent no posts. Try refreshing in a bit.'))
  if (feed.cards.length && !filter) view.append(moreFooter('foryou:more', feed.more, () => void loadFeed(false, true)))
}

/** The end of a batch: loading the next page, a button for it, or that the batch is done. */
function moreFooter(key: string, more: boolean, run: () => void): HTMLElement {
  if (loading.has(key)) return h('div', { class: 'more' }, h('i', { class: 'spinner' }), 'Loading more...')
  if (more) {
    const b = h('button', { class: 'btn' }, 'Load more')
    b.addEventListener('click', run)
    return h('div', { class: 'more' }, b)
  }
  return h('div', { class: 'more' }, "That's all for this batch. Refresh for a new one.")
}

/** Near the end of the list, the next page of the batch on screen loads. */
main.addEventListener(
  'scroll',
  () => {
    if (searchResults || filter || main.scrollHeight - main.scrollTop - main.clientHeight > MORE_WITHIN_PX) return
    if (tab === 'foryou' && feed?.more) void loadFeed(false, true)
    else if (tab === 'explore' && categoryId !== null && explores.get(exKey(categoryId, exploreMode))?.more) void loadExplore(categoryId, exploreMode, false, true)
  },
  { passive: true },
)

async function loadExplore(id: number, mode: BrpExploreMode, refresh: boolean, more = false) {
  const key = `explore:${exKey(id, mode)}`
  const moreKey = `${key}:more`
  if (loading.has(key) || loading.has(moreKey)) return
  loading.add(more ? moreKey : key)
  if (explores.has(exKey(id, mode)) && tab === 'explore') draw(false)
  let toTop = false
  try {
    const ex = await ask<BrpExplore>('brp.explore', { categoryId: id, mode, refresh, more }, 90_000)
    explores.set(exKey(id, mode), ex)
    keep(SNAP.explore(id, mode), ex)
    toTop = refresh
  } catch (err) {
    failed('Explore', err)
  } finally {
    loading.delete(more ? moreKey : key)
    if (tab === 'explore') {
      draw(false)
      if (toTop) main.scrollTop = 0
    }
  }
}

function pickCategory(id: number) {
  categoryId = id
  void orca.storage.set(KEY.category, id).catch(() => {})
  draw(false)
}

function segmented(): HTMLElement {
  const seg = h('div', { class: 'seg', role: 'group' }, h('i', { class: 'knob' }))
  const modes: BrpExploreMode[] = ['trending', 'top']
  const buttons = modes.map(m => {
    const b = h('button', { 'aria-pressed': String(exploreMode === m) }, m === 'trending' ? 'Trending' : 'Top')
    b.addEventListener('click', () => {
      exploreMode = m
      void orca.storage.set(KEY.exploreMode, m).catch(() => {})
      draw(false)
    })
    return b
  })
  seg.append(...buttons)
  requestAnimationFrame(() => {
    const on = buttons[modes.indexOf(exploreMode)]
    const knob = seg.querySelector('.knob') as HTMLElement
    knob.style.width = `${on.offsetWidth}px`
    knob.style.transform = `translateX(${on.offsetLeft - 2}px)`
  })
  return seg
}

function drawExplore(view: HTMLElement) {
  if (categories.length === 0) {
    if (!loading.has('categories')) {
      loading.add('categories')
      void ask<{ categories: BrpCategory[] }>('brp.categories', {})
        .then(r => {
          categories = r.categories
          keep(SNAP.categories, categories)
        })
        .catch(err => failed('Categories', err))
        .finally(() => {
          loading.delete('categories')
          if (tab === 'explore') draw(false)
        })
    }
    view.append(skeleton(4))
    return
  }
  if (categoryId === null || !categories.some(c => c.id === categoryId)) categoryId = (categories.find(c => /tech/i.test(c.name)) ?? categories[0]).id
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Category' })
  for (const c of categories) {
    const b = h('button', { class: 'chip', 'aria-pressed': String(c.id === categoryId) }, c.name)
    b.addEventListener('click', () => pickCategory(c.id))
    chips.append(b)
  }
  view.append(chips)
  requestAnimationFrame(() => chips.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' }))
  const id = categoryId
  const mode = exploreMode
  const ex = explores.get(exKey(id, mode))
  if (!ex && !loading.has(`explore:${exKey(id, mode)}`)) void loadExplore(id, mode, false)
  view.append(h('div', { class: 'bar' }, segmented(), h('span', { class: 'grow' }), refreshButton(`explore:${exKey(id, mode)}`, () => void loadExplore(id, mode, true))))
  if (!ex) {
    view.append(skeleton())
    return
  }
  if (ex.note) view.append(h('div', { class: 'note' }, ex.note))
  const cards = ex.cards
  view.append(cards.length ? cardList(cards) : empty('Quiet in here', 'No recent posts in this category right now.'))
  if (cards.length && !filter) view.append(moreFooter(`explore:${exKey(id, mode)}:more`, ex.more, () => void loadExplore(id, mode, false, true)))
  if (ex.pubs.length && !filter) {
    view.append(h('h4', { class: 'section' }, `Leading in ${ex.category?.name ?? 'this category'}`))
    const row = h('div', { class: 'pubs' })
    ex.pubs.forEach((p, i) => row.append(pubCard(p, i)))
    view.append(row)
  }
}

function pubCard(pub: BrpPub, i: number): HTMLElement {
  const on = followed(pub)
  const b = h('button', { class: 'btn', 'aria-pressed': String(on) }, on ? 'Following' : 'Follow')
  b.addEventListener('click', () => void follow(pub, !on))
  return h('div', { class: 'pubcard', style: `--i:${i}` }, logo(pub), h('b', {}, clean(pub.name)), h('span', {}, pub.description ?? ''), b)
}

async function loadFollowing(refresh: boolean) {
  if (loading.has('following')) return
  loading.add('following')
  if (following) draw(false)
  try {
    following = await ask<BrpFollowing>('brp.following', { refresh }, 90_000)
    keep(SNAP.following, following)
  } catch (err) {
    failed('Following', err)
  } finally {
    loading.delete('following')
    if (tab === 'following') draw(false)
  }
}

function drawFollowing(view: HTMLElement) {
  if (!following || Date.now() - following.at > STALE_MS) void loadFollowing(false)
  if (!following) {
    view.append(skeleton(4))
    return
  }
  view.append(
    h(
      'div',
      { class: 'bar' },
      h('span', { class: 'pill', 'data-source': following.source }, h('i'), following.source === 'substack' ? 'Your subscriptions' : 'Followed here'),
      h('span', {}, `${following.rows.length} newsletter${following.rows.length === 1 ? '' : 's'}`),
      h('span', { class: 'grow' }),
      refreshButton('following', () => void loadFollowing(true)),
    ),
  )
  if (following.note && following.rows.length > 0) view.append(h('div', { class: 'note' }, following.note))
  if (following.rows.length === 0) {
    view.append(empty('Not following anyone yet', following.note ?? 'Follow newsletters from Explore or from any post.', { label: 'Go to Explore', run: () => setTab('explore') }))
    return
  }
  const now = Date.now()
  following.rows.forEach((row, i) => {
    const nameHit = filter !== '' && clean(row.pub.name).toLowerCase().includes(filter.toLowerCase())
    const latest = filter && !nameHit ? row.latest.filter(c => matches(c, filter)) : row.latest
    if (filter && !nameHit && latest.length === 0) return
    const status = row.subscribed ? 'Subscribed' : 'Following'
    const actions = h('div', { style: 'display:flex;gap:4px' })
    if (!row.subscribed) {
      const sub = h('button', { class: 'btn primary', title: 'Subscribe for free on Substack' }, 'Subscribe')
      sub.addEventListener('click', () => void subscribe(row.pub))
      actions.append(sub)
    }
    if (row.followed) actions.append(iconButton(ICON.star, 'Unfollow', true, () => void follow(row.pub, false)))
    const list = h('ul')
    for (const c of latest) {
      const li = h('li', { class: c.key in lib.read ? 'read' : '', 'data-key': c.key },h('span', {}, clean(c.title)), c.paid ? h('span', { class: 'tag', style: 'flex:none' }, 'paid') : null, h('time', {}, ago(c.date, now)))
      li.addEventListener('click', () => void openReader(c))
      list.append(li)
    }
    view.append(
      h(
        'div',
        { class: 'follow', style: `--i:${Math.min(i, 14)}` },
        h('div', { class: 'head' }, logo(row.pub), h('div', { class: 'who' }, h('b', {}, clean(row.pub.name)), h('span', {}, status)), actions),
        latest.length ? list : h('div', { class: 'note', style: 'margin:6px 0 0 39px' }, 'No posts could be read from its feed.'),
      ),
    )
  })
}

async function loadSaved(refresh: boolean) {
  if (loading.has('saved')) return
  loading.add('saved')
  if (saved) draw(false)
  try {
    saved = await ask<BrpSaved>('brp.saved', { refresh }, 90_000)
    keep(SNAP.saved, saved)
  } catch (err) {
    failed('Saved', err)
    // the bookmarks kept here still show
    saved = { source: 'local', cards: lib.saved, note: 'Saved posts could not be loaded, so these are only the posts saved here.', at: Date.now() }
  } finally {
    loading.delete('saved')
    if (tab === 'saved') draw(false)
  }
}

function drawSaved(view: HTMLElement) {
  if (!saved || Date.now() - saved.at > STALE_MS) void loadSaved(false)
  if (!saved) {
    view.append(skeleton(4))
    return
  }
  const cards = saved.cards
  if (cards.length === 0) {
    const signIn = login.state !== 'in' ? { label: 'Sign in to Substack', run: () => $('account').click() } : undefined
    view.append(empty('Nothing saved yet', saved.note ?? 'Save a post on Substack, or press the bookmark on any post here. Both show up in this list.', signIn))
    return
  }
  const unread = cards.filter(c => !(c.key in lib.read)).length
  view.append(
    h(
      'div',
      { class: 'bar' },
      h('span', { class: 'pill', 'data-source': saved.source }, h('i'), saved.source === 'substack' ? 'Your Substack saves' : 'Saved here'),
      h('span', {}, `${cards.length} saved, ${unread} unread`),
      h('span', { class: 'grow' }),
      refreshButton('saved', () => void loadSaved(true)),
    ),
  )
  if (saved.note) view.append(h('div', { class: 'note' }, saved.note))
  view.append(cardList(cards))
}

function drawSearch(view: HTMLElement) {
  const r = searchResults as NonNullable<typeof searchResults>
  const back = h('button', { class: 'btn' }, 'Clear')
  back.addEventListener('click', clearSearch)
  view.append(h('div', { class: 'bar' }, h('span', { class: 'pill', 'data-source': 'substack' }, h('i'), 'Substack search'), h('span', {}, `"${r.q}"`), h('span', { class: 'grow' }), back))
  if (loading.has('search')) {
    view.append(skeleton())
    return
  }
  if (r.note) view.append(h('div', { class: 'note' }, r.note))
  view.append(cardList(r.cards))
}

/** Draws the tab on screen. `animate` false keeps the list still (a refresh, a mark). */
function draw(animate = true) {
  const top = main.scrollTop
  const view = h('div', { class: animate ? 'view' : '' })
  if (searchResults) drawSearch(view)
  else if (tab === 'foryou') drawForYou(view)
  else if (tab === 'explore') drawExplore(view)
  else if (tab === 'following') drawFollowing(view)
  else drawSaved(view)
  if (!animate) for (const el of view.querySelectorAll<HTMLElement>('.card, .follow, .pubcard')) el.style.animation = 'none'
  main.replaceChildren(view)
  if (!animate) main.scrollTop = top
  placeList()
}

// ---------- staying where the reader left off ----------
//
// Orca throws the panel's frame away when another panel or bot takes the sidebar, so the tab, the
// open post and both scroll positions are kept in storage (./view.ts) and put back on start.

const store = new ViewStore(orca.storage as never)
/** Where the list is scrolled to, as a card and how far into it. */
let listAt: Anchor | null = null
/** A list position still to put back, once the cards it names are drawn. */
let pendingList: Anchor | null = null
/** Where the open post is scrolled to, as a paragraph and how far into it. */
let readerAt: Anchor | null = null
/** Until then, the reader keeps putting `readerAt` back as pictures load and the text settles. */
let settleUntil = 0

/** How far `el` sits below the top of `box`'s content. From layout, not from the screen, so the
 *  cards' and paragraphs' slide-in animations can't throw it off. */
function topIn(el: HTMLElement, box: HTMLElement): number {
  let y = 0
  let n: Element | null = el
  while (n instanceof HTMLElement && n !== box && !n.contains(box)) {
    y += n.offsetTop
    n = n.offsetParent
  }
  if (n === box) return y
  // `el` and `box` share an offset parent above `box`
  for (let b: Element | null = box; b instanceof HTMLElement && b !== n; b = b.offsetParent) y -= b.offsetTop + b.clientTop
  return y
}

function blocksIn(box: HTMLElement, els: Iterable<HTMLElement>, text: (el: HTMLElement) => string): Block[] {
  const out: Block[] = []
  for (const el of els) {
    if (el.offsetHeight === 0 && el.offsetWidth === 0) continue
    out.push({ top: topIn(el, box), height: el.offsetHeight, text: text(el) })
  }
  return out
}
const listBlocks = () => blocksIn(main, main.querySelectorAll<HTMLElement>('[data-key]'), el => el.dataset.key ?? '')
const proseBlocks = () => blocksIn(scroller, article.querySelectorAll<HTMLElement>('.prose > *'), el => el.textContent ?? '')

function saveView() {
  store.save({ v: 1, tab, search: searchResults?.q ?? null, list: pendingList ?? listAt, reader: current ? { card: cardOnly(current), at: readerAt } : null })
}
/** The card fields of a post: the open post carries its whole text, kept apart under ARTICLE_KEY. */
const cardOnly = ({ key, url, pub, slug, title, subtitle, author, date, cover, paid, reactions, words }: BrpCard): BrpCard => ({ key, url, pub, slug, title, subtitle, author, date, cover, paid, reactions, words })

/** Puts a waiting list position back, if its cards are on screen. */
function placeList() {
  if (!pendingList || current) return
  const blocks = listBlocks()
  if (blocks.length === 0) return
  const top = scrollFor(blocks, pendingList)
  listAt = pendingList
  pendingList = null
  if (top !== null) main.scrollTop = top
}

/** Puts the reader back on its paragraph. */
function placeReader() {
  if (!readerAt) return
  const top = scrollFor(proseBlocks(), readerAt)
  if (top !== null && Math.abs(scroller.scrollTop - top) > 1) scroller.scrollTo({ top, behavior: 'instant' })
}
const settling = () => performance.now() < settleUntil
function settle(ms = 4000) {
  settleUntil = performance.now() + ms
  placeReader()
  requestAnimationFrame(placeReader)
}

function watchView() {
  main.addEventListener(
    'scroll',
    () => {
      if (pendingList || current) return
      listAt = anchorAt(listBlocks(), main.scrollTop)
      saveView()
    },
    { passive: true },
  )
  scroller.addEventListener(
    'scroll',
    () => {
      // while a post is being put back, its own scrolls are not the reader's
      if (!current || settling() || !article.querySelector('.prose')) return
      readerAt = anchorAt(proseBlocks(), scroller.scrollTop)
      saveView()
    },
    { passive: true },
  )
  // a hand on the list or the reader means its own scroll wins over anything being put back
  for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) {
    main.addEventListener(ev, () => (pendingList = null), { passive: true })
    scroller.addEventListener(ev, () => (settleUntil = 0), { passive: true })
  }
  // a resize reflows the text: the same paragraph stays at the top
  let width = scroller.clientWidth
  new ResizeObserver(() => {
    const w = scroller.clientWidth
    if (current && w !== width && w > 0) placeReader()
    width = w
  }).observe(scroller)
  // pictures arriving above the paragraph push it down while the post is being put back
  new ResizeObserver(() => {
    if (current && settling()) placeReader()
  }).observe(article)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void store.flush()
  })
  window.addEventListener('pagehide', () => void store.flush())
}

// ---------- the reader ----------

const reader = $('reader')
const article = $('article')
const scroller = $('scroller')
let current: BrpCard | null = null
let shownAt = 0
let readMs = 0
let openSeq = 0

function timing(running: boolean) {
  if (running && shownAt === 0) shownAt = performance.now()
  if (!running && shownAt !== 0) {
    readMs += performance.now() - shownAt
    shownAt = 0
  }
}

document.addEventListener('visibilitychange', () => {
  if (current) timing(document.visibilityState === 'visible')
})

function drawReaderButtons() {
  if (!current) return
  const saved = savedKeys().has(current.key)
  const read = current.key in lib.read
  const fol = followed(current.pub)
  $('r-save').setAttribute('aria-pressed', String(saved))
  $('r-save').title = saved ? 'Remove from Saved' : 'Save for later'
  $('r-read').setAttribute('aria-pressed', String(read))
  $('r-read').title = read ? 'Mark unread' : 'Mark read'
  $('r-follow').setAttribute('aria-pressed', String(fol))
  $('r-follow').title = fol ? `Unfollow ${clean(current.pub.name)}` : `Follow ${clean(current.pub.name)}`
}

function articleHead(a: BrpCard | BrpArticle): HTMLElement[] {
  const now = Date.now()
  const out: HTMLElement[] = []
  if (a.cover) {
    const img = h('img', { class: 'cover', alt: '' })
    loadImage(img, a.cover, 640)
    out.push(img)
  }
  out.push(h('div', { class: 'kicker' }, clean(a.pub.name), a.paid ? h('span', { class: 'tag' }, 'paid') : null))
  out.push(h('h1', {}, a.title))
  if (a.subtitle) out.push(h('p', { class: 'sub' }, a.subtitle))
  out.push(h('div', { class: 'byline' }, a.author ? h('b', {}, a.author) : null, a.date ? h('span', {}, longDate(a.date, now)) : null, a.words ? h('span', {}, readTime(a.words)) : null))
  return out
}

/**
 * Opens a post. `back` puts back one the panel had open before it was closed: shown at once from
 * the copy kept in storage (no slide, no list showing first), on the paragraph it was left at.
 */
async function openReader(card: BrpCard, back?: { kept: BrpArticle | null; at: Anchor | null }) {
  if (current) closeReader(false)
  const seq = ++openSeq
  current = card
  resetTalk()
  readMs = 0
  shownAt = 0
  readerAt = back?.at ?? null
  timing(document.visibilityState === 'visible')
  $('r-where').textContent = clean(card.pub.name)
  $('progress').style.transform = 'scaleX(0)'
  drawReaderButtons()
  if (back?.kept) showArticle(card, back.kept, true)
  else article.replaceChildren(...articleHead(card), skeleton(3))
  if (back) {
    // straight into place: the reader does not slide in over the list
    reader.style.transition = 'none'
    reader.classList.add('open')
    void reader.offsetWidth
    requestAnimationFrame(() => (reader.style.transition = ''))
  } else {
    scroller.scrollTop = 0
    reader.classList.add('open')
    $('r-back').focus({ preventScroll: true })
  }
  if (back?.kept) settle()
  saveView()
  try {
    const a = await ask<BrpArticle>('brp.article', { card })
    if (seq !== openSeq) return
    void store.keepArticle({ ...a, key: card.key })
    if (back?.kept && art && (a.html !== art.html || a.preview !== art.preview)) {
      // the post changed since it was kept (say, all of it now that the reader subscribed): drawn
      // again in place, put back at the paragraph being read
      showArticle(card, a, true)
      settle()
      return
    }
    if (back?.kept && art) {
      // the kept copy stays on screen; only the counts and what can be done change
      Object.assign(art, { likes: a.likes, liked: a.liked, restacks: a.restacks, restacked: a.restacked, commentCount: a.commentCount, commentsFor: a.commentsFor, ref: a.ref })
      current = { ...card, ...a, key: card.key }
      drawEngage()
      drawReaderButtons()
      return
    }
    showArticle(card, a, readerAt !== null)
    if (readerAt) settle()
  } catch (err) {
    if (seq !== openSeq || back?.kept) return
    const retry = h('button', { class: 'btn' }, icon(ICON.refresh), 'Try again')
    retry.addEventListener('click', () => {
      // the same post again, not a close and reopen: a post that never loaded is not counted as read
      if (current?.key !== card.key) return
      current = null
      void openReader(card, { kept: null, at: readerAt })
    })
    const open = h('button', { class: 'btn primary' }, icon(ICON.open), 'Open the original')
    open.addEventListener('click', () => void openOriginal(card.url))
    article.replaceChildren(...articleHead(card), h('div', { class: 'note' }, `This post would not load here (${why(err)}).`), h('div', { class: 'end' }, retry, open))
  }
}

/** `still` draws it without the fade-in, for a post being put back where it was. */
function showArticle(card: BrpCard, a: BrpArticle, still = false) {
  current = { ...card, ...a, key: card.key }
  art = { ...a }
  drawArticle(a, still)
  drawReaderButtons()
}

function drawArticle(a: BrpArticle, still = false) {
  const prose = h('div', { class: 'prose' })
  prose.append(sanitize(a.html))
  const width = Math.min(640, article.clientWidth || 360)
  for (const img of prose.querySelectorAll<HTMLImageElement>('img[data-src]')) loadImage(img, img.dataset.src as string, width)
  prose.querySelectorAll<HTMLElement>(':scope > *').forEach((el, i) => (still ? (el.style.animation = 'none') : (el.style.animationDelay = `${Math.min(i, 10) * 30}ms`)))
  const open = h('button', { class: 'btn primary' }, icon(ICON.open), 'Open the original')
  open.addEventListener('click', () => void openOriginal(a.url))
  const parts: HTMLElement[] = [...articleHead(a)]
  if (a.ref) parts.push(h('div', { class: 'actions', 'data-spot': 'top' }))
  parts.push(prose)
  if (a.ref) parts.push(h('div', { class: 'actions', 'data-spot': 'end' }))
  if (a.preview && a.wall === 'subscribers') {
    const how = login.state === 'in' ? 'Subscribe to it on Substack (free is enough), then open the post here again.' : 'Subscribe to it on Substack (free is enough), then sign in here.'
    parts.push(h('div', { class: 'wall' }, h('b', {}, 'The rest is for subscribers'), h('p', {}, how), open))
  } else if (a.preview) {
    parts.push(h('div', { class: 'wall' }, h('b', {}, 'The rest is for paid subscribers'), h('p', {}, 'This is the free preview. The full post stays on Substack.'), open))
  } else {
    const save = h('button', { class: 'btn' }, icon(ICON.save), 'Save')
    save.addEventListener('click', () => current && void mark(current, { saved: true }))
    parts.push(h('div', { class: 'end' }, open, save))
  }
  if (a.ref) parts.push(h('section', { class: 'talk', id: 'comments', 'aria-label': 'Comments' }))
  article.replaceChildren(...parts)
  if (a.ref) {
    drawEngage()
    drawTalk()
    watchTalk()
  }
}

// ---------- likes and comments ----------

/** The thread on screen: the pages read so far, changed in place by likes and new comments. */
type Talk = { comments: BrpComment[]; next: number | null; top: number; count: number; me: number | null; canWrite: boolean; note: string | null }

/** The open post, with its live like and comment count. */
let art: BrpArticle | null = null
let talk: Talk | null = null
let talkState: 'idle' | 'loading' | 'more' | 'error' = 'idle'
let talkError: string | null = null
/** Unsent text per box: 'post' for the post's own box, 'reply:<id>' for a reply. */
const drafts = new Map<string, string>()
const draftErrors = new Map<string, string>()
/** The box showing what will be posted, before it is sent. */
let reviewing: string | null = null
let replyTo: number | null = null
let confirmDelete: number | null = null
const expanded = new Set<number>()
/** Writes on their way: 'like:post', 'like:<id>', 'send:<box>', 'del:<id>'. */
const busy = new Set<string>()
let talkWatch: IntersectionObserver | null = null
let tempSeq = 0
const REPLIES_SHOWN = 3

function resetTalk() {
  art = null
  talk = null
  talkState = 'idle'
  talkError = null
  drafts.clear()
  draftErrors.clear()
  reviewing = null
  replyTo = null
  confirmDelete = null
  expanded.clear()
  busy.clear()
  restackAsk = null
  postError = null
  talkWatch?.disconnect()
  talkWatch = null
}

/** The thread loads when the reader gets near it, not before. */
function watchTalk() {
  talkWatch?.disconnect()
  const sec = document.getElementById('comments')
  if (!sec) return
  talkWatch = new IntersectionObserver(
    entries => {
      if (!entries.some(e => e.isIntersecting)) return
      talkWatch?.disconnect()
      talkWatch = null
      void loadTalk(false)
    },
    { root: scroller, rootMargin: '0px 0px 300px 0px' },
  )
  talkWatch.observe(sec)
}

const signedIn = () => login.state === 'in'
const canWrite = () => signedIn() && talk !== null && talk.canWrite

async function loadTalk(refresh: boolean, more = false) {
  const a = art
  if (!a?.ref) return
  if (talkState === 'loading' || talkState === 'more') return
  if (talk && !refresh && !more) return
  talkWatch?.disconnect()
  talkWatch = null
  talkState = more ? 'more' : 'loading'
  talkError = null
  drawTalk()
  try {
    const t = await ask<BrpThread>('brp.comments', { ref: a.ref, offset: more ? (talk?.next ?? 0) : 0, refresh }, 60_000)
    if (art !== a) return
    const fresh: Talk = { comments: t.comments, next: t.next, top: t.top, count: t.count, me: t.me, canWrite: t.canWrite, note: t.note }
    talk = more && talk ? { ...fresh, comments: appendPage(talk.comments, t.comments), me: t.me ?? talk.me } : fresh
    if (!more) a.commentCount = t.count
    talkState = 'idle'
  } catch (err) {
    if (art !== a) return
    talkState = more ? 'idle' : 'error'
    talkError = why(err)
    if (more) failed('More comments', err)
  } finally {
    if (art === a) {
      drawEngage()
      drawTalk()
    }
  }
}

/** Where an action bar sits: under the byline, or at the end of the post. */
type Spot = 'top' | 'end'
/** The restack confirm open under one of the bars, and the last write on the post that failed. */
let restackAsk: Spot | null = null
let postError: string | null = null

/** The post's Like, Restack and Comments buttons. Drawn twice: under the byline and after the post. */
function actionBar(spot: Spot): HTMLElement {
  const a = art as BrpArticle
  const out = !signedIn()
  const like = h(
    'button',
    {
      class: 'act',
      'aria-pressed': String(a.liked),
      title: out ? 'Sign in to like' : a.liked ? 'Unlike this post' : 'Like this post',
      'aria-label': `${a.liked ? 'Unlike' : 'Like'} this post, ${plural(a.likes, 'like')}`,
      'aria-busy': busy.has('like:post') ? 'true' : undefined,
    },
    icon(ICON.heart),
    h('span', { class: 'lbl' }, a.liked ? 'Liked' : 'Like'),
    a.likes > 0 ? h('span', { class: 'n' }, a.likes.toLocaleString('en')) : null,
  )
  like.addEventListener('click', () => void likePost())
  const restacking = busy.has('restack')
  const restack = h(
    'button',
    {
      class: 'act restack',
      'aria-pressed': String(a.restacked),
      'aria-expanded': String(restackAsk === spot),
      title: out ? 'Sign in to restack' : a.restacked ? 'Undo your restack' : 'Restack to your followers',
      'aria-label': `${a.restacked ? 'Undo restack' : 'Restack'}, ${plural(a.restacks, 'restack')}`,
      'aria-busy': restacking ? 'true' : undefined,
    },
    icon(ICON.restack),
    h('span', { class: 'lbl' }, restacking ? (a.restacked ? 'Restacking…' : 'Undoing…') : a.restacked ? 'Restacked' : 'Restack'),
    a.restacks > 0 ? h('span', { class: 'n' }, a.restacks.toLocaleString('en')) : null,
  )
  restack.addEventListener('click', () => askRestack(spot))
  const talkBtn = h(
    'button',
    { class: 'act', title: 'Go to the comments', 'aria-label': `Comments, ${plural(a.commentCount, 'comment')}` },
    icon(ICON.comment),
    a.commentCount > 0 ? h('span', { class: 'n' }, a.commentCount.toLocaleString('en')) : h('span', { class: 'lbl' }, 'Comment'),
  )
  talkBtn.addEventListener('click', () => {
    document.getElementById('comments')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    void loadTalk(false)
  })
  const bar = h('div', { class: 'actions', 'data-spot': spot }, h('div', { class: 'acts' }, like, restack, talkBtn))
  if (out) bar.append(h('p', { class: 'hint' }, 'Sign in to like, restack or comment.'))
  if (restackAsk === spot) bar.append(restackConfirm(spot))
  if (postError) bar.append(h('p', { class: 'err', role: 'alert' }, postError))
  return bar
}

/** Says exactly what a restack (or its undo) does, before anything is sent. */
function restackConfirm(spot: Spot): HTMLElement {
  const a = art as BrpArticle
  const undo = a.restacked
  const go = h('button', { class: 'btn primary' }, icon(ICON.restack), undo ? 'Undo restack' : 'Restack')
  go.addEventListener('click', () => void restackPost(!undo))
  const close = () => {
    restackAsk = null
    drawEngage(spot)
  }
  const cancel = h('button', { class: 'btn' }, 'Cancel')
  cancel.addEventListener('click', close)
  const box = h(
    'div',
    { class: 'review restack-ask', role: 'group', 'aria-label': undo ? 'Undo restack' : 'Restack' },
    h('p', { class: 'as' }, undo ? undoingAs(a.title, clean(a.pub.name)) : restackingAs(login.who, a.title, clean(a.pub.name))),
    h('div', { class: 'row' }, cancel, go),
  )
  box.addEventListener('keydown', e => {
    if (e.key === 'Escape') close()
  })
  return box
}

function askRestack(spot: Spot) {
  const a = art
  if (!a?.ref) return
  if (!signedIn()) {
    toast('Sign in to restack')
    return
  }
  if (busy.has('restack')) return
  restackAsk = restackAsk === spot ? null : spot
  postError = null
  drawEngage(spot)
}

/** Redraws both bars; `focus` puts the keyboard back on that bar's restack (or confirm) button. */
function drawEngage(focus?: Spot) {
  if (!art) return
  for (const el of article.querySelectorAll<HTMLElement>('.actions')) el.replaceWith(actionBar(el.dataset.spot as Spot))
  if (focus) article.querySelector<HTMLElement>(`.actions[data-spot="${focus}"] ${restackAsk === focus ? '.restack-ask .primary' : '.restack'}`)?.focus({ preventScroll: true })
}

async function likePost() {
  const a = art
  if (!a?.ref) return
  if (!signedIn()) {
    toast('Sign in to like')
    return
  }
  if (busy.has('like:post')) return
  const before = { liked: a.liked, likes: a.likes }
  const on = !a.liked
  a.liked = on
  a.likes = Math.max(0, a.likes + (on ? 1 : -1))
  postError = null
  busy.add('like:post')
  drawEngage()
  try {
    const r = await ask<BrpLiked>('brp.like', { ref: a.ref, on }, 30_000)
    a.liked = r.liked
    if (r.likes !== null) a.likes = r.likes
  } catch (err) {
    a.liked = before.liked
    a.likes = before.likes
    postError = `${on ? 'Like' : 'Unlike'} not saved. ${why(err)}`
    failed(on ? 'Like not saved' : 'Unlike not saved', err)
  } finally {
    busy.delete('like:post')
    if (art === a) drawEngage()
  }
}

/** Restacks (`on`) or undoes it: shown at once, put back with the reason if Substack refuses. */
async function restackPost(on: boolean) {
  const a = art
  if (!a?.ref || !signedIn() || busy.has('restack')) return
  const spot = restackAsk ?? undefined
  const before = { restacked: a.restacked, restacks: a.restacks }
  restackAsk = null
  postError = null
  a.restacked = on
  a.restacks = Math.max(0, a.restacks + (on ? 1 : -1))
  busy.add('restack')
  drawEngage()
  try {
    const r = await ask<BrpRestacked>('brp.restack', { ref: a.ref, on }, 30_000)
    a.restacked = r.restacked
    if (r.restacks !== null) a.restacks = r.restacks
    if (art === a) toast(on ? 'Restacked to your followers' : 'Restack undone')
  } catch (err) {
    a.restacked = before.restacked
    a.restacks = before.restacks
    postError = `${on ? 'Not restacked' : 'Restack not undone'}. ${why(err)}`
    failed(on ? 'Not restacked' : 'Restack not undone', err)
  } finally {
    busy.delete('restack')
    if (art === a) drawEngage(spot)
  }
}

async function likeOne(c: BrpComment) {
  const a = art
  if (!a?.ref || !talk) return
  if (!canWrite()) {
    toast('Sign in to like or comment')
    return
  }
  const key = `like:${c.id}`
  if (busy.has(key) || c.id < 0) return
  const was = findComment(talk.comments, c.id)
  if (!was) return
  const on = !was.liked
  talk.comments = likeComment(talk.comments, c.id, on)
  busy.add(key)
  drawTalk()
  try {
    const r = await ask<BrpLiked>('brp.like', { ref: a.ref, commentId: c.id, on }, 30_000)
    if (art === a && talk) talk.comments = likeComment(talk.comments, c.id, r.liked, r.likes)
  } catch (err) {
    if (art === a && talk) talk.comments = likeComment(talk.comments, c.id, was.liked, was.likes)
    failed(on ? 'Like not saved' : 'Unlike not saved', err)
  } finally {
    busy.delete(key)
    if (art === a) drawTalk()
  }
}

async function sendComment(box: string, parent: BrpComment | null) {
  const a = art
  if (!a?.ref || !talk || !canWrite()) return
  const key = `send:${box}`
  const text = (drafts.get(box) ?? '').trim()
  if (busy.has(key) || text === '') return
  busy.add(key)
  draftErrors.delete(box)
  // shown at once, marked as sending; the box keeps its disabled Post button until Substack answers
  const temp: BrpComment = { id: -++tempSeq, body: text, name: login.who ?? 'You', handle: null, photo: null, userId: talk.me, date: Date.now(), likes: 0, liked: false, byAuthor: false, deleted: false, replies: [] }
  talk.comments = insertComment(talk.comments, temp, parent?.id ?? null)
  talk.count++
  a.commentCount++
  if (parent) expanded.add(parent.id)
  drawTalk()
  drawEngage()
  try {
    const { comment } = await ask<{ comment: BrpComment }>('brp.comment', { ref: a.ref, body: text, parentId: parent?.id ?? null }, 45_000)
    if (art !== a || !talk) return
    talk.comments = replaceComment(talk.comments, temp.id, comment)
    if (comment.userId && talk.me === null) talk.me = comment.userId
    drafts.delete(box)
    if (reviewing === box) reviewing = null
    if (parent && replyTo === parent.id) replyTo = null
    toast(parent ? 'Reply posted' : 'Comment posted')
  } catch (err) {
    if (art !== a || !talk) return
    talk.comments = removeComment(talk.comments, temp.id)
    talk.count = Math.max(0, talk.count - 1)
    a.commentCount = Math.max(0, a.commentCount - 1)
    if (reviewing === box) reviewing = null
    draftErrors.set(box, `Not posted. ${why(err)}`)
    failed('Not posted', err)
  } finally {
    busy.delete(key)
    if (art === a) {
      drawTalk()
      drawEngage()
    }
  }
}

async function deleteOne(c: BrpComment) {
  const a = art
  if (!a?.ref || !talk || !canWrite()) return
  const key = `del:${c.id}`
  if (busy.has(key)) return
  busy.add(key)
  confirmDelete = null
  const before = talk.comments
  talk.comments = removeComment(talk.comments, c.id)
  talk.count = Math.max(0, talk.count - 1)
  a.commentCount = Math.max(0, a.commentCount - 1)
  drawTalk()
  drawEngage()
  try {
    await ask('brp.uncomment', { ref: a.ref, commentId: c.id }, 30_000)
    toast('Comment deleted')
  } catch (err) {
    if (art === a && talk) {
      talk.comments = before
      talk.count++
      a.commentCount++
    }
    failed('Not deleted', err)
  } finally {
    busy.delete(key)
    if (art === a) {
      drawTalk()
      drawEngage()
    }
  }
}

const paragraphs = (text: string) => text.split(/\n{2,}|\n/).filter(p => p.trim() !== '').map(p => h('p', {}, p))

function avatar(c: BrpComment): HTMLElement {
  const box = h('div', { class: 'ava' }, initials(c.name || '?'))
  if (c.photo) {
    const img = h('img', { alt: '' })
    box.textContent = ''
    box.append(img)
    loadImage(img, c.photo, 24)
  }
  return box
}

/** A box for a comment (`parent` null) or a reply: write, then see exactly what will post and where, then post. */
function composer(box: string, parent: BrpComment | null): HTMLElement {
  const a = art as BrpArticle
  const el = h('div', { class: 'composer' })
  const sending = busy.has(`send:${box}`)
  const text = drafts.get(box) ?? ''
  if (reviewing === box || sending) {
    const where = postingAs(login.who ? clean(login.who) : null, clean(a.title), clean(a.pub.name), parent ? clean(parent.name) : null)
    const edit = h('button', { class: 'btn', disabled: sending }, 'Edit')
    edit.addEventListener('click', () => {
      reviewing = null
      drawTalk(box)
    })
    const post = h('button', { class: 'btn primary', disabled: sending, 'aria-busy': sending ? 'true' : undefined }, sending ? 'Posting...' : 'Post publicly')
    post.addEventListener('click', () => void sendComment(box, parent))
    el.append(h('div', { class: 'review' }, h('div', { class: 'where' }, where), h('div', { class: 'said' }, ...paragraphs(text.trim()))), h('div', { class: 'row' }, edit, post))
  } else {
    const ta = h('textarea', { rows: parent ? 2 : 3, maxlength: 10000, placeholder: parent ? `Reply to ${clean(parent.name)}` : 'Write a comment', 'data-box': box, 'aria-label': parent ? 'Your reply' : 'Your comment' })
    ta.value = text
    const review = h('button', { class: 'btn primary', disabled: text.trim() === '' }, 'Review')
    review.title = 'See what will post, and where, before it does'
    const toReview = () => {
      if (ta.value.trim() === '') return
      reviewing = box
      drawTalk()
    }
    review.addEventListener('click', toReview)
    ta.addEventListener('input', () => {
      drafts.set(box, ta.value)
      review.disabled = ta.value.trim() === ''
    })
    ta.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        if (parent) {
          replyTo = null
          drawTalk()
        } else ta.blur()
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        toReview()
      }
    })
    const row = h('div', { class: 'row' })
    if (parent) {
      const cancel = h('button', { class: 'btn' }, 'Cancel')
      cancel.addEventListener('click', () => {
        replyTo = null
        drawTalk()
      })
      row.append(cancel)
    }
    row.append(review)
    el.append(ta, row)
  }
  const err = draftErrors.get(box)
  if (err) el.append(h('div', { class: 'err', role: 'alert' }, err))
  return el
}

function commentEl(c: BrpComment, depth: number): HTMLElement {
  const now = Date.now()
  const pending = c.id < 0
  const li = h('li', { class: `cmt${pending ? ' pending' : ''}${depth >= 3 ? ' deep' : ''}` })
  if (c.deleted) {
    li.append(h('div', { class: 'gone' }, 'Comment deleted'))
  } else {
    const mine = talk?.me !== null && talk?.me !== undefined && c.userId === talk.me
    const head = h('div', { class: 'who' }, avatar(c), h('b', {}, clean(c.name)), c.byAuthor ? h('span', { class: 'tag' }, 'author') : null, mine ? h('span', { class: 'tag me' }, 'you') : null, h('time', {}, pending ? 'Posting...' : ago(c.date, now)))
    const acts = h('div', { class: 'acts' })
    const like = h('button', { class: 'eng small', 'aria-pressed': String(c.liked), disabled: pending, 'aria-busy': busy.has(`like:${c.id}`) ? 'true' : undefined, title: canWrite() ? (c.liked ? 'Unlike' : 'Like') : 'Sign in to like or comment' }, icon(ICON.heart), h('span', {}, c.likes > 0 ? String(c.likes) : ''))
    like.setAttribute('aria-label', c.liked ? 'Unlike this comment' : 'Like this comment')
    like.addEventListener('click', () => void likeOne(c))
    acts.append(like)
    if (canWrite() && !pending) {
      const reply = h('button', { class: 'link' }, 'Reply')
      reply.addEventListener('click', () => {
        replyTo = replyTo === c.id ? null : c.id
        drawTalk(replyTo === c.id ? `reply:${c.id}` : undefined)
      })
      acts.append(reply)
      if (mine) {
        if (confirmDelete === c.id) {
          const yes = h('button', { class: 'link danger' }, 'Delete for everyone')
          yes.addEventListener('click', () => void deleteOne(c))
          const no = h('button', { class: 'link' }, 'Keep')
          no.addEventListener('click', () => {
            confirmDelete = null
            drawTalk()
          })
          acts.append(yes, no)
        } else {
          const del = h('button', { class: 'link', disabled: busy.has(`del:${c.id}`) }, 'Delete')
          del.addEventListener('click', () => {
            confirmDelete = c.id
            drawTalk()
          })
          acts.append(del)
        }
      }
    }
    li.append(head, h('div', { class: 'txt' }, ...paragraphs(c.body)), acts)
    if (replyTo === c.id && canWrite()) li.append(composer(`reply:${c.id}`, c))
  }
  if (c.replies.length) {
    const open = expanded.has(c.id) || c.replies.length <= REPLIES_SHOWN
    const shown = open ? c.replies : c.replies.slice(0, REPLIES_SHOWN - 1)
    const list = h('ul', { class: 'cmts replies' }, ...shown.map(r => commentEl(r, depth + 1)))
    if (!open) {
      const more = h('button', { class: 'link' }, `Show ${plural(c.replies.length - shown.length, 'more reply', 'more replies')}`)
      more.addEventListener('click', () => {
        expanded.add(c.id)
        drawTalk()
      })
      list.append(h('li', { class: 'morereplies' }, more))
    }
    li.append(list)
  }
  return li
}

function talkKids(): Node[] {
  const a = art as BrpArticle
  const out: Node[] = []
  const count = talk?.count ?? a.commentCount
  const refresh = refreshButton('talk', () => void loadTalk(true))
  if (talkState === 'loading') refresh.classList.add('spin')
  out.push(h('div', { class: 'talk-head' }, h('b', {}, 'Comments'), count > 0 ? h('span', {}, count.toLocaleString('en')) : null, h('span', { class: 'grow' }), talk ? refresh : null))
  if (!signedIn()) {
    const sign = h('button', {}, 'Sign in to like or comment')
    sign.addEventListener('click', () => $('account').click())
    out.push(h('div', { class: 'note hint' }, 'Reading only. ', sign))
  } else if (talk && !talk.canWrite) {
    out.push(h('div', { class: 'note hint' }, talk.note ?? 'Liking and commenting are off for this post here. Open the original to join in.'))
  } else if (talk) {
    if (a.commentsFor === 'nobody') out.push(h('div', { class: 'note' }, 'The newsletter turned comments off on this post.'))
    else {
      if (a.commentsFor === 'paid') out.push(h('div', { class: 'note' }, 'This newsletter takes comments from paid subscribers only. Substack will refuse one otherwise.'))
      out.push(composer('post', null))
    }
  }
  if (talkState === 'loading' && !talk) {
    out.push(skeleton(2))
  } else if (talkState === 'error' && !talk) {
    const retry = h('button', {}, 'Try again')
    retry.addEventListener('click', () => void loadTalk(true))
    out.push(h('div', { class: 'note' }, talkError ?? 'The comments would not load.', ' ', retry))
  } else if (!talk) {
    const show = h('button', { class: 'btn' }, icon(ICON.comment), count > 0 ? `Show ${plural(count, 'comment')}` : 'Show comments')
    show.addEventListener('click', () => void loadTalk(false))
    out.push(h('div', { class: 'talk-wait' }, show))
  } else if (talk.comments.length === 0) {
    out.push(h('div', { class: 'gone' }, 'No comments yet.'))
  } else {
    out.push(h('ul', { class: 'cmts' }, ...talk.comments.map(c => commentEl(c, 0))))
    if (talk.next !== null) {
      const left = Math.max(0, talk.top - talk.next)
      const more = h('button', { class: 'btn', disabled: talkState === 'more' }, talkState === 'more' ? 'Loading...' : `Show more comments${left ? ` (${left.toLocaleString('en')} more threads)` : ''}`)
      more.addEventListener('click', () => void loadTalk(false, true))
      out.push(h('div', { class: 'talk-more' }, more))
    }
  }
  return out
}

/** Draws the thread again, keeping the caret in the box being typed in (or putting it in `focus`). */
function drawTalk(focus?: string) {
  const sec = document.getElementById('comments')
  if (!sec || !art) return
  const act = document.activeElement
  const typing = act instanceof HTMLTextAreaElement && sec.contains(act) ? { box: act.dataset.box, from: act.selectionStart, to: act.selectionEnd } : null
  sec.replaceChildren(...talkKids())
  const want = focus ?? typing?.box
  const ta = want ? sec.querySelector<HTMLTextAreaElement>(`textarea[data-box="${want}"]`) : null
  if (ta) {
    ta.focus({ preventScroll: true })
    if (typing && typing.box === want) ta.setSelectionRange(typing.from, typing.to)
  }
}

function closeReader(animate = true) {
  if (!current) return
  timing(false)
  const card = current
  const ms = Math.round(readMs)
  const atEnd = progress(scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight) > 0.85
  current = null
  readerAt = null
  settleUntil = 0
  openSeq++
  resetTalk()
  saveView()
  void store.dropArticle()
  if (animate) reader.classList.remove('open')
  void ask('brp.history', { card, ms }).catch(() => {})
  if ((ms >= READ_AFTER_MS || atEnd) && !(card.key in lib.read)) void mark(card, { read: true })
  else draw(false)
}

$('r-back').addEventListener('click', () => closeReader())
$('r-save').addEventListener('click', () => current && void mark(current, { saved: !savedKeys().has(current.key) }))
$('r-read').addEventListener('click', () => current && void mark(current, { read: !(current.key in lib.read) }))
$('r-follow').addEventListener('click', () => current && void follow(current.pub, !followed(current.pub)))
$('r-open').addEventListener('click', () => current && void openOriginal(current.url))
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && current) closeReader()
})
scroller.addEventListener(
  'scroll',
  () => {
    $('progress').style.transform = `scaleX(${progress(scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight)})`
  },
  { passive: true },
)

// links inside a post: another Substack post opens here, anything else in the browser
article.addEventListener('click', e => {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  e.preventDefault()
  const anchor = a.getAttribute('data-anchor')
  if (anchor) {
    document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    return
  }
  const href = a.getAttribute('href')
  if (!href) return
  const card = cardFromUrl(href)
  if (card) void openReader(card)
  else void openOriginal(href)
})

async function openOriginal(url: string) {
  try {
    if (orca.shell) {
      const r = await orca.shell.openExternal(url)
      if (r.opened || r.reason === 'cancelled') return
    }
  } catch {
    // Orca's browser below
  }
  try {
    const r = await ask<{ opened: boolean }>('brp.open', { url })
    if (!r.opened) toast('Could not open the browser')
  } catch (err) {
    failed('Could not open it', err)
  }
}

// ---------- development: switch tabs for screenshots ----------

orca.plugin.on('demo.tab' as never, ((input: { tab?: string; category?: number; open?: number; url?: string; comments?: boolean }) => {
  if (input.category) pickCategory(input.category)
  if (input.tab) setTab(input.tab as Tab)
  if (typeof input.open === 'number') {
    const card = main.querySelectorAll<HTMLElement>('.card')[input.open]
    card?.click()
  }
  const linked = typeof input.url === 'string' ? cardFromUrl(input.url) : null
  if (linked) void openReader(linked)
  if (input.comments) {
    document.getElementById('comments')?.scrollIntoView({ block: 'start' })
    void loadTalk(false)
  }
}) as never)

// ---------- start ----------

async function start() {
  watchView()
  const [savedTab, savedCat, savedMode, kept] = await Promise.all([
    orca.storage.get(KEY.tab).catch(() => null),
    orca.storage.get(KEY.category).catch(() => null),
    orca.storage.get(KEY.exploreMode).catch(() => null),
    store.load(),
  ])
  if (typeof savedTab === 'string' && TABS.includes(savedTab as Tab)) tab = savedTab as Tab
  const view = kept.view
  if (view) {
    tab = view.tab
    pendingList = view.list
    if (view.search) {
      q.value = view.search
      $('q-clear').hidden = false
    }
  }
  if (typeof savedCat === 'number') categoryId = savedCat
  if (savedMode === 'top' || savedMode === 'trending') exploreMode = savedMode
  const [sFeed, sFollowing, sSaved, sCats, sExplore] = await Promise.all([
    orca.storage.get(SNAP.foryou).catch(() => null),
    orca.storage.get(SNAP.following).catch(() => null),
    orca.storage.get(SNAP.saved).catch(() => null),
    orca.storage.get(SNAP.categories).catch(() => null),
    categoryId === null ? null : orca.storage.get(SNAP.explore(categoryId, exploreMode)).catch(() => null),
  ])
  const isList = (v: unknown, field: string) => v !== null && typeof v === 'object' && Array.isArray((v as Record<string, unknown>)[field])
  if (isList(sFeed, 'cards')) feed = sFeed as unknown as BrpFeed
  if (isList(sFollowing, 'rows')) following = sFollowing as unknown as BrpFollowing
  if (isList(sSaved, 'cards')) saved = sSaved as unknown as BrpSaved
  if (Array.isArray(sCats)) categories = sCats as unknown as BrpCategory[]
  if (categoryId !== null && isList(sExplore, 'cards')) explores.set(exKey(categoryId, exploreMode), sExplore as unknown as BrpExplore)
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab))
  moveInk()
  // the list draws still (no cards sliding in) when the panel is coming back to where it was
  if (view?.search) void runSearch(view.search)
  else draw(!view)
  // in the same turn as the list, so the list never shows on its own before the post covers it
  if (view?.reader) void openReader(view.reader.card, { kept: kept.article, at: view.reader.at })
  const [l, s, st] = await Promise.all([
    ask<BrpLibrary>('brp.library', {}).catch(() => null),
    ask<BrpLogin>('brp.login', { action: 'status' }).catch(() => null),
    ask<BrpSettings>('brp.settings', {}).catch(() => null),
  ])
  if (l) lib = l
  if (s) login = s
  if (st) {
    settings = st
    drawSettings()
  }
  drawAccount()
  draw(false)
}

void start()
