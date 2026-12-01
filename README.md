# Brain Rot Premium

A Substack reader in an Orca side panel. Free posts open in a clean reader view, without
subscribe boxes or popups; a post's comments wait below it until you scroll to them. The panel
is global: it does not change when you switch workspaces or chats, and it stays where you left it.

![For You, Explore and Following](docs/listing/s1-lists-light.png)

![Saved, settings and Following](docs/listing/s3-saved-dark.png)

The screenshots use demo data: the newsletters, posts, people and comments in them are invented.

## What it does

- **Reader.** Title, author, date, text and images, in Orca's light or dark theme. Substack's
  widgets (subscribe boxes, share buttons, paywall prompts, embeds) are removed. "Open the
  original" opens the post in an Orca browser tab. A post opened for 20 seconds, or scrolled
  past 85%, is marked read.
- **Likes, restacks and comments.** Like, Restack and Comments buttons sit under the byline
  and again at the end of the post. Under the post is its comment thread: replies nested, each
  with its author, time and hearts. It loads only when you scroll to it (or press Comments),
  20 threads at a time. Signed out it is read-only. Signed in you can like the post or any
  comment (press again to unlike), restack the post to your Substack followers (press again to
  undo), comment, reply, and delete your own comments. A restack and a comment are public, so
  each first shows exactly what will be shared, as whom and where, and only its own button
  sends it. A like, restack or comment shows at once and is put back, with Substack's reason,
  if Substack refuses it.

  ![The reader, the comment thread and the restack check](docs/listing/s2-reader-dark.png)

- **Free posts, in English.** Paid posts are hidden on every tab unless **Include paid posts in
  recommendations** is on (the sliders button in the header; off by default). With it on, a paid
  post shows the free preview Substack itself serves, with a "Paid" tag and a link to the
  original. The plugin never tries to get past a paywall. Posts not in English are hidden on every
  tab: Substack's own language setting for the post or newsletter when it gives one, and a quick
  check of the title and subtitle either way.
- **For You.** A batch of 40 posts, 30 more each time you scroll near the end, and a fresh batch
  of posts you have not been shown on refresh. Signed in, it draws on your Substack home feed,
  your subscriptions, the posts you liked and restacked (their newsletters count for a lot; the
  posts themselves are left out), the newsletters all of those recommend, and the leaderboards of
  a few broad categories. Signed out, it uses what you read here (which newsletters, for how
  long) and what those recommend, then what is trending. Posts already shown, opened or marked
  read are not shown again. A pill above the list says where the batch comes from.
- **Explore.** Substack's categories, each with Trending and Top posts from its leaderboard,
  paged and refreshed the same way, and a row of its leading newsletters to follow. The last
  category is remembered.
- **Following.** Signed in: your real Substack subscriptions. Signed out: a list of newsletters
  you follow from the panel, kept on this machine and fed by each newsletter's RSS. Subscribe
  (free) opens the newsletter's own subscribe page in an Orca tab.
- **Saved.** Signed in: your Saved list on Substack (your reading list), followed by any posts
  bookmarked only in the panel. Bookmarking a post in the panel also saves it on Substack, and
  taking the bookmark off unsaves it there. Signed out, or when Substack's list can't be read:
  the bookmarks kept on this machine, with a note saying why.
- **Picks up where you left off.** Switch to another panel or bot, or restart Orca, and the panel
  comes back on the same tab, with the same post open at the same paragraph and the list scrolled
  where it was. The spot is kept as a paragraph, not a pixel offset, so it holds when the panel is
  resized. The open post is kept too, so it shows at once, and still shows when Substack can't be
  reached; with no copy kept, the reader offers to try again.
- **Read and search.** Mark posts read or unread, filter any list as you type, and press Enter to
  search all of Substack.

## Signing in

Sign-in is optional. Click **Sign in** in the panel's header. Substack's sign-in page opens in a
tab of Orca's browser, in the workspace on screen. Once you are signed in there, the plugin reads
the session cookie from that tab, keeps it only in the plugin's encrypted secrets, and closes the
tab. If you are already signed in to Substack there, this happens on its own. If the tab is closed
first, or nothing arrives within two minutes, the panel goes back to **Sign in** with a note, and
clicking **Waiting...** brings the tab back or opens a new one. Click the account pill twice to sign
out of the panel, which deletes the plugin's copy of the cookie.

Signing out of the panel does not sign you out of Substack in Orca's browser. The sign-in happened
in that browser, so its Substack session stays there, where anything that drives Orca's browser
(an agent, for example) can use it. To end it, open substack.com in an Orca browser tab and sign
out there.

## What it touches

Orca's install prompt lists the plugin's capabilities. It runs as a trusted worker, so it can also
run the `orca` command-line tool, as your own terminal could. This is everything it reaches:

| What | Why |
| --- | --- |
| Encrypted secrets (`secrets:own`): Substack's session cookie, only when signed in | Signed-in feed, subscriptions, Saved, likes, restacks and comments |
| Plugin storage (`storage:own`): the posts you opened and for how long (the last 500), bookmarks, read marks, newsletters followed from the panel, posts already shown, settings, and the open tab, post and scroll spot | For You ranking, the signed-out lists, and picking up where you left off |
| `workspace:read`: only `workspace.readContext`, for the id of the workspace on screen | So a browser tab opens in the workspace you are looking at. It does not list or read other workspaces |
| `orca tab create`, `tab switch`, `tab close` | The sign-in tab, "Open the original" and Subscribe |
| `orca tab list`, for the sign-in tab's own workspace, every 3 seconds while signing in | Noticing that the sign-in tab was closed |
| `orca cookie get --url https://substack.com` on the sign-in tab | Picking up the session cookie after you sign in. Only substack.com's cookies are read |
| Orca's browser profile | Signing in there leaves a Substack session in it (see above) |
| `https://substack.com` and `https://<name>.substack.com` | Posts, comments, feeds, categories and search, and with the cookie, signed-in reads and actions |
| A newsletter's own custom domain | Its public posts and RSS only. The cookie is never sent there |
| `https://substackcdn.com` | Images, resized for the panel |

Nothing else: no analytics or telemetry, no other hosts, no browser cookie databases, keychain or
files outside the plugin's own storage.

## How it is built

```
src/
  worker.ts          request handlers; the panel has no network, so the worker fetches everything
  protocol.ts        the typed contract between panel and worker
  substack/api.ts    every Substack JSON endpoint and field the plugin reads, in one file
  substack/rss.ts    newsletter RSS, for followed newsletters when signed out
  substack/http.ts   the polite fetcher: cache, rate limit, back-off
  login.ts           one-time sign-in through Orca's browser, cookie in encrypted secrets
  recs.ts            how much a newsletter or post counts: reading history, freshness, likes
  pool.ts            a batch served a page at a time, from sources asked only when needed
  sources.ts         For You's and Explore's sources: feed, subscriptions, likes, recommendations
  filters.ts         English only, and paid posts only when asked for
  service.ts         what each tab asks for
  images.ts          images as data URLs, sized through Substack's own image CDN
  tabs.ts            opens browser tabs in the focused workspace
panel/
  index.html         styles and layout
  main.ts            the app
  sanitize.ts        allowlist sanitizer for post HTML
  thread.ts          the comment thread as the panel holds it: likes, new comments, rollbacks
  format.ts          dates, read time, emoji stripping
```

Substack has no public API. The endpoints used are the ones substack.com and each newsletter's
site call for themselves. They all live in `src/substack/api.ts`, so a change on Substack's side
is fixed in one file.

### Being polite to Substack

Every request goes through `src/substack/http.ts`: at most two at a time, at least 300 ms apart,
and a 60-second pause after a 429 or 503. Answers are cached, and a cached answer is served if the
network fails. For You and Explore ask only as many sources as the page on screen needs, and
fetch one page ahead in the background. A page waits at most 8 seconds for Substack when it has
posts to show already, and a source Substack asks to slow down is tried once more later. A
refresh within 20 minutes serves posts already fetched and not yet shown; after that it skips the
cache and asks Substack again.

Signed in, For You checks the session as well as reading the feed: Substack sends its public home
feed to anyone, even with a session it no longer knows, so the feed alone cannot tell. When the
session has ended or the feed fails, the panel says which feed it shows instead and why. Comments
check it the same way, and a like or comment that Substack refuses as signed out signs you out
with a note saying so.

Likes, restacks and comments are writes, and are handled apart from reads: they wait their turn
in the same queue, but are never cached, never shared between callers and never follow a
redirect. The session cookie belongs to substack.com, so a signed-in request only goes to
substack.com or the newsletter's own `https://<name>.substack.com` address, never to its custom
domain. A post whose newsletter address is not known can still be restacked, since a restack is
your own act on substack.com, but its likes and comments stay read-only. Substack sends a post's
whole thread in one answer, so the plugin pages it itself.

| Answer | Kept for |
| --- | --- |
| A post's comments, and whether you liked or restacked it | 2 minutes |
| Likes, restacks, comments and deletes | never |
| Home feed, and your public likes and restacks | 10 minutes |
| Subscriptions | 30 minutes |
| Search | 30 minutes |
| A followed newsletter's RSS | 30 minutes |
| A newsletter's posts | 1 hour |
| A post | 6 hours |
| Category leaderboards | 6 hours |
| Categories and recommendations | 24 hours |

The panel also keeps what each tab last showed, so it paints at once when opened and refreshes
in the background only when the list is more than 15 minutes old.

## Install

Requires Orca 1.4.248 or later.

```sh
git clone https://github.com/sanchman21/orca-brain-rot-premium
cd orca-brain-rot-premium
orca plugin install .
```

Orca lists what the plugin may do and asks for approval. Then open **Brain Rot Premium** from the
right sidebar's panel list.

## Develop

```sh
npm install
npm run typecheck        # writes .orca/types, then runs tsc
npm test                 # orca plugin test .
npm run check            # orca plugin check .
orca plugin dev load .   # run it from this folder; edits reload
```
