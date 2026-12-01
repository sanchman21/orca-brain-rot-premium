// A newsletter's public RSS feed (<name>.substack.com/feed): the one documented way in, and what the
// local follow list reads. A small reader for the few tags Substack writes, no XML library.

import type { BrpCard, BrpPub } from 'orca'
import { originOf, slugOf } from './api.ts'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decode(s: string): string {
  return s
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))
  return m ? decode(m[1].trim()) : ''
}

function attr(xml: string, name: string, attribute: string): string {
  const m = xml.match(new RegExp(`<${name}\\s[^>]*${attribute}="([^"]*)"`, 'i'))
  return m ? decode(m[1]) : ''
}

const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

/** The newsletter and its posts, newest first, from an RSS document. */
export function parseRss(xml: string, known: BrpPub | null, limit = 10): { pub: BrpPub | null; cards: BrpCard[] } {
  const channel = xml.split(/<item[\s>]/i)[0] ?? ''
  const link = tag(channel, 'link')
  const base = known?.base ?? originOf(link)
  const name = known?.name || tag(channel, 'title')
  if (!base || !name) return { pub: null, cards: [] }
  const image = channel.match(/<image>([\s\S]*?)<\/image>/i)
  const pub: BrpPub = {
    id: known?.id ?? null,
    name,
    base,
    subdomain: known?.subdomain ?? null,
    logo: known?.logo ?? (image ? tag(image[1], 'url') || null : null),
    description: known?.description ?? (plain(tag(channel, 'description')) || null),
  }
  const cards: BrpCard[] = []
  for (const m of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
    const item = m[1]
    const url = tag(item, 'link')
    const title = plain(tag(item, 'title'))
    if (!url || !title) continue
    const date = Date.parse(tag(item, 'pubDate'))
    const body = tag(item, 'content:encoded')
    cards.push({
      key: url,
      url,
      pub,
      slug: slugOf(url),
      title,
      subtitle: plain(tag(item, 'description')),
      author: plain(tag(item, 'dc:creator')) || name,
      date: Number.isFinite(date) ? date : 0,
      cover: attr(item, 'enclosure', 'url') || null,
      // the feed does not say; the reader finds out when the post is opened
      paid: false,
      reactions: 0,
      words: body ? plain(body).split(' ').length : 0,
    })
    if (cards.length >= limit) break
  }
  return { pub, cards }
}

/** Where a newsletter's RSS feed is. */
export function feedUrl(pub: BrpPub): string {
  return pub.subdomain ? `https://${pub.subdomain}.substack.com/feed` : `${pub.base}/feed`
}
