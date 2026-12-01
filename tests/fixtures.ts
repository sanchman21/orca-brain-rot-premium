// Small copies of what Substack answers, cut down to the fields the plugin reads.
import type { BrpCard, BrpPub } from 'orca'

export const pubRaw = (id: number, name: string, sub: string, custom: string | null = null) => ({
  id,
  name,
  subdomain: sub,
  custom_domain: custom,
  custom_domain_optional: false,
  logo_url: `https://substack-post-media.s3.amazonaws.com/${sub}.png`,
  hero_text: `${name} writes things.`,
})

export const postRaw = (id: number, slug: string, base: string, extra: Record<string, unknown> = {}) => ({
  id,
  publication_id: 1,
  title: `Post ${slug}`,
  subtitle: `About ${slug}`,
  slug,
  canonical_url: `${base}/p/${slug}`,
  post_date: '2026-11-20T10:00:00.000Z',
  audience: 'everyone',
  cover_image: `https://substack-post-media.s3.amazonaws.com/${slug}.jpg`,
  reaction_count: 10,
  wordcount: 920,
  publishedBylines: [{ name: 'Ada Writer' }],
  ...extra,
})

export const pub = (name: string, base: string, id: number | null = 1): BrpPub => ({ id, name, base, subdomain: null, logo: null, description: null })

export const card = (key: string, p: BrpPub, extra: Partial<BrpCard> = {}): BrpCard => ({
  key,
  url: key,
  pub: p,
  slug: key.split('/p/')[1] ?? null,
  title: `Title ${key}`,
  subtitle: '',
  author: 'Someone',
  date: Date.parse('2026-11-25T00:00:00Z'),
  cover: null,
  paid: false,
  reactions: 0,
  words: 500,
  ...extra,
})

export const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title><![CDATA[The Example Letter]]></title>
  <description><![CDATA[Notes on <b>examples</b>.]]></description>
  <link>https://example.substack.com</link>
  <image><url>https://substackcdn.com/image/fetch/logo.png</url><title>The Example Letter</title></image>
  <item>
    <title><![CDATA[Fish &amp; chips, ranked]]></title>
    <description><![CDATA[A definitive list.]]></description>
    <link>https://example.substack.com/p/fish-and-chips</link>
    <dc:creator><![CDATA[Ada Writer]]></dc:creator>
    <pubDate>Mon, 24 Nov 2026 09:00:00 GMT</pubDate>
    <enclosure url="https://substack-post-media.s3.amazonaws.com/fish.jpg" length="0" type="image/jpeg"/>
    <content:encoded><![CDATA[<p>one two three four</p>]]></content:encoded>
  </item>
  <item>
    <title>Second &#8220;post&#8221;</title>
    <link>https://example.substack.com/p/second</link>
    <pubDate>Sun, 23 Nov 2026 09:00:00 GMT</pubDate>
  </item>
</channel>
</rss>`

/** A comment as Substack's thread answer has it (the fields of a real one, names made up). */
export const commentRaw = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  body: `Comment ${id} by ${name}.\n\nA second paragraph.`,
  publication_id: 35,
  post_id: 500,
  user_id: id * 10,
  ancestor_path: '',
  type: 'comment',
  deleted: false,
  date: '2026-11-25T20:18:18.177Z',
  edited_at: null,
  status: 'published',
  name,
  photo_url: null,
  handle: name.toLowerCase(),
  reaction: null,
  reactions: { '❤': 3 },
  reaction_count: 3,
  children: [],
  metadata: { is_author: false, membership_state: 'subscribed' },
  children_count: 0,
  ...extra,
})

/** A post answer with what likes and comments read: its id, its newsletter and the reader's heart. */
export const fullPostRaw = (extra: Record<string, unknown> = {}) => ({
  ...postRaw(500, 'big-one', 'https://www.custom.blog', { publication_id: 35 }),
  body_html: '<p>hello</p>',
  reactions: { '❤': 209 },
  reaction: null,
  comment_count: 44,
  restacks: 17,
  write_comment_permissions: 'everyone',
  publishedBylines: [{ name: 'Ada Writer', publicationUsers: [{ publication: { id: 35, subdomain: 'custom', custom_domain: 'www.custom.blog' } }] }],
  ...extra,
})
