// The panel <-> worker contract, declared once: the panel and src/worker.ts both read it.
export {}

declare module 'orca' {
  /** A newsletter. `base` is where it lives (https://name.substack.com or its own domain). */
  export type BrpPub = {
    id: number | null
    name: string
    base: string
    /** Its substack.com subdomain, when known: the RSS feed and the subscribe page hang off it. */
    subdomain: string | null
    logo: string | null
    description: string | null
    /** Its language as Substack sets it ("en", "es", ...), when known. */
    lang?: string | null
  }

  /** A post as a row in a list. `key` is its canonical URL, the one id used everywhere. */
  export type BrpCard = {
    key: string
    url: string
    pub: BrpPub
    slug: string | null
    title: string
    subtitle: string
    author: string
    /** ms since the epoch; 0 when unknown. */
    date: number
    cover: string | null
    /** Paid subscribers only: the reader shows the free preview and a "paid" tag. */
    paid: boolean
    reactions: number
    words: number
    /** The post's language as Substack sets it, when known. */
    lang?: string | null
  }

  /** Who may comment on a post, as its newsletter set it. */
  export type BrpCommentsFor = 'everyone' | 'paid' | 'nobody'

  /**
   * Where a post's likes and comments live. `base` is where its public thread is read; `home` is its
   * newsletter's substack.com address, the only place a signed-in request (with the session cookie)
   * is sent. `home` is null when the post did not say it: then likes and comments are read-only.
   */
  export type BrpPostRef = { url: string; base: string; home: string | null; postId: number; pubId: number | null }

  /** Who the rest of a cut-short post is for: paid subscribers, or any subscriber (free ones too). */
  export type BrpWall = 'paid' | 'subscribers'

  /**
   * A post opened in the reader. `html` is as much as Substack serves this reader: the whole post,
   * or (`preview`) only the part before its wall.
   */
  export type BrpArticle = BrpCard & {
    html: string
    preview: boolean
    /** Who may read past the wall, when `preview`; null for a whole post. */
    wall: BrpWall | null
    /** Null when Substack's answer had no post id: no likes or comments then. */
    ref: BrpPostRef | null
    likes: number
    /** Whether the signed-in reader has liked it (always false signed out). */
    liked: boolean
    commentCount: number
    commentsFor: BrpCommentsFor
    /** How many readers shared it to their followers. */
    restacks: number
    /** Whether the signed-in reader has restacked it (always false signed out). */
    restacked: boolean
  }

  /** One comment and its replies. */
  export type BrpComment = {
    id: number
    body: string
    name: string
    handle: string | null
    photo: string | null
    userId: number | null
    /** ms since the epoch. */
    date: number
    likes: number
    liked: boolean
    /** Written by the post's author. */
    byAuthor: boolean
    /** Removed: kept so its replies keep their place. */
    deleted: boolean
    replies: BrpComment[]
  }

  /** A page of a post's thread: `comments` are top-level, each with all its replies. */
  export type BrpThread = {
    postId: number
    comments: BrpComment[]
    offset: number
    /** The offset of the next page, or null on the last one. */
    next: number | null
    /** Top-level comments in the whole thread. */
    top: number
    /** Every comment in the thread, replies included. */
    count: number
    /** The signed-in reader's Substack user id, when known: their own comments can be deleted. */
    me: number | null
    /** Likes and comments can be sent: signed in, and the post's home is known. */
    canWrite: boolean
    note: string | null
    at: number
  }

  /** What a like or unlike left: the count Substack now says, when it said one. */
  export type BrpLiked = { liked: boolean; likes: number | null }

  /** What a restack or undo left: the count Substack now says, when it said one. */
  export type BrpRestacked = { restacked: boolean; restacks: number | null }

  /** Where For You came from this time. */
  export type BrpSource = 'substack' | 'local' | 'popular'

  export type BrpFeed = {
    source: BrpSource
    /** Why this source, when it is not the one asked for (signed in but not Substack's own feed). */
    note: string | null
    /** Every post of this batch so far, best first; loading more adds to the end. */
    cards: BrpCard[]
    /** Whether asking for more could bring more posts. */
    more: boolean
    at: number
  }

  export type BrpCategory = { id: number; name: string; slug: string }

  export type BrpExploreMode = 'trending' | 'top'

  /** One category in one mode: a batch of posts like For You's, and the category's leading newsletters. */
  export type BrpExplore = { category: BrpCategory | null; mode: BrpExploreMode; cards: BrpCard[]; more: boolean; pubs: BrpPub[]; note: string | null; at: number }

  /** The reader's settings, kept by the worker. */
  export type BrpSettings = {
    /** Show posts only paid subscribers can read in full. Off: no paid post shows on any tab. */
    includePaid: boolean
  }

  export type BrpFollowRow = { pub: BrpPub; latest: BrpCard[]; subscribed: boolean; followed: boolean }

  export type BrpFollowing = { source: 'substack' | 'local'; rows: BrpFollowRow[]; note: string | null; at: number }

  export type BrpLogin = {
    state: 'out' | 'waiting' | 'in'
    /** The signed-in reader's name, when Substack says it. */
    who: string | null
    note: string | null
  }

  /** What the person keeps locally: saved posts, what they read, and their own follows. */
  export type BrpLibrary = {
    saved: BrpCard[]
    /** Post key -> when it was marked read. */
    read: Record<string, number>
    follows: BrpPub[]
  }

  /**
   * The Saved tab. Signed in, the reader's Saved list on Substack comes first, then posts bookmarked
   * only here; each post once. `source` is 'local' when Substack's list could not be read, and
   * `note` says why.
   */
  export type BrpSaved = { source: 'substack' | 'local'; cards: BrpCard[]; note: string | null; at: number }

  interface PluginPanelEvents {
    /** The Substack sign-in moved on: the tab opened, the cookie arrived, or the session ended. */
    'brp.login': BrpLogin
  }

  interface PluginRequests {
    /**
     * For You: a batch of posts from Substack's own feed, the subscriptions, what the reader liked and
     * restacked and what those recommend (signed in), else picks made here from what was read. `more`
     * adds the next page to the batch; `refresh` starts a new batch of posts not shown before.
     */
    'brp.foryou': { input: { refresh?: boolean; more?: boolean } | undefined; output: BrpFeed }
    /** Substack's public categories. */
    'brp.categories': { input: Record<string, never> | undefined; output: { categories: BrpCategory[] } }
    /** One category's trending or top posts, paged like For You, and its leading newsletters. */
    'brp.explore': { input: { categoryId: number; mode?: BrpExploreMode; refresh?: boolean; more?: boolean }; output: BrpExplore }
    /** Reads the settings, or changes the ones given. */
    'brp.settings': { input: Partial<BrpSettings> | undefined; output: BrpSettings }
    /** The newsletters followed, each with its latest posts. */
    'brp.following': { input: { refresh?: boolean } | undefined; output: BrpFollowing }
    /** Follows or unfollows a newsletter in the local list. */
    'brp.follow': { input: { pub: BrpPub; on: boolean }; output: BrpLibrary }
    /** Opens the newsletter's own subscribe page in Orca's browser, signed in, for a free subscription. */
    'brp.subscribe': { input: { pub: BrpPub }; output: { opened: boolean; note: string | null } }
    /** One post for the reader. */
    'brp.article': { input: { card: BrpCard }; output: BrpArticle }
    /** A page of a post's comments, best first, 20 top-level comments at a time. */
    'brp.comments': { input: { ref: BrpPostRef; offset?: number; refresh?: boolean }; output: BrpThread }
    /** Likes or unlikes the post itself, or one of its comments (`commentId`). Signed in only. */
    'brp.like': { input: { ref: BrpPostRef; commentId?: number; on: boolean }; output: BrpLiked }
    /** Posts a public comment under the reader's name, or a reply to `parentId`. Signed in only. */
    'brp.comment': { input: { ref: BrpPostRef; body: string; parentId?: number | null }; output: { comment: BrpComment } }
    /** Restacks the post to the reader's Substack followers, or undoes it (`on: false`). Signed in only. */
    'brp.restack': { input: { ref: BrpPostRef; on: boolean }; output: BrpRestacked }
    /** Deletes one of the reader's own comments. Signed in only. */
    'brp.uncomment': { input: { ref: BrpPostRef; commentId: number }; output: { ok: boolean } }
    /** The reader was open on a post for `ms`; feeds the local recommendations. */
    'brp.history': { input: { card: BrpCard; ms: number }; output: { ok: boolean } }
    /** The Saved tab: the reader's Substack saves merged with the posts bookmarked here. */
    'brp.saved': { input: { refresh?: boolean } | undefined; output: BrpSaved }
    /** Saved, read and follows. */
    'brp.library': { input: Record<string, never> | undefined; output: BrpLibrary }
    /**
     * Marks a post read or unread, or saves it or lets it go. Signed in, saving also saves it on
     * Substack; `note` says why that part did not happen.
     */
    'brp.mark': { input: { card: BrpCard; read?: boolean; saved?: boolean }; output: BrpLibrary & { note?: string | null } }
    /** Substack's search over posts. */
    'brp.search': { input: { q: string }; output: { cards: BrpCard[]; note: string | null } }
    /** Remote images as data URLs (plugin frames have no network). */
    'brp.images': { input: { urls: string[]; width?: number }; output: { images: Record<string, string | null> } }
    /** Sign in (opens a Substack tab in Orca's browser), ask where it stands, or sign out. */
    'brp.login': { input: { action: 'start' | 'status' | 'logout' }; output: BrpLogin }
    /** Opens a URL in a tab of Orca's browser (when the default browser can't be asked). */
    'brp.open': { input: { url: string }; output: { opened: boolean } }
  }
}
