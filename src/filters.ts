// What may show on any tab: posts in English, and paid posts only when the reader asked for them.
//
// Language comes from Substack when it says it (each post and newsletter carries a `language`, "en"
// for English). When it does not, or a newsletter set to English writes in another language, a
// cheap check of the title and subtitle catches the clear cases: mostly non-Latin letters, or
// several common words of another language and few English ones. Short or mixed titles pass.

import type { BrpCard, BrpPub, BrpSettings } from 'orca'

const EN = new Set(
  'the and of to for with that this you your how why what when who it its are was were we our my be been from at by not about more than into out new just can will all their there they them his her i me us do does is on or but if have has had'.split(
    ' ',
  ),
)

// Common short words of the languages Substack sees most after English. Words English shares
// ("a", "in", "die", "an", "is", "no", "son") are left out, so an English title never scores here.
const OTHER = new Set(
  [
    // shared by several of them
    'de la en un et al je',
    // Spanish
    'el los las del que y una por para con es se su sus lo como más pero sobre entre cuando también qué cómo porque está están hay muy sin hacia desde',
    // Portuguese
    'os da das dos não em um uma é ao com mais seu sua isso ele ela são foi tem pelo pela também já você nós muito pra',
    // French
    'le les des du et est pour qui dans sur pas au aux ce cette avec être sont mais ou nous vous leur très tout comme fait été',
    // German
    'der das und ist nicht ein eine zu den von mit für auf sich des dem auch wie wir ich sind wird oder aber noch nach bei über warum',
    // Italian
    'il gli della di che è per non sono nel alla delle degli anche questo perché più',
    // Dutch
    'het een van niet met voor op zijn dat ik wat hoe ook maar naar',
  ]
    .join(' ')
    .split(' '),
)

/** Whether a language code is English ("en", "en-US", "en_GB"). */
export const isEnglishCode = (lang: string) => /^en(?:[-_]|$)/i.test(lang.trim())

/** Whether text is clearly not English. Unsure (too short, mixed) is false. */
export function looksForeign(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? []
  if (letters.length < 4) return false
  const latin = letters.filter(ch => /\p{Script=Latin}/u.test(ch)).length
  if (latin / letters.length < 0.6) return true
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? []
  let en = 0
  let other = 0
  for (const w of words) {
    if (EN.has(w)) en++
    else if (OTHER.has(w)) other++
    else if (/[ñãõçßœ¿¡]/.test(w)) other += 0.5
  }
  return other >= 2 && other > en * 2
}

/** Whether a newsletter is known to write in another language. */
export function foreignPub(pub: BrpPub): boolean {
  return typeof pub.lang === 'string' && pub.lang !== '' && !isEnglishCode(pub.lang)
}

/** Whether a post is in English: its language when Substack says it, and its title and subtitle either way. */
export function isEnglish(card: BrpCard): boolean {
  const lang = card.lang || card.pub.lang || null
  if (lang && !isEnglishCode(lang)) return false
  return !looksForeign(`${card.title} ${card.subtitle}`)
}

/** Whether a post may show at all under the settings: English, and free unless paid ones are asked for. */
export function allowed(card: BrpCard, settings: BrpSettings): boolean {
  return (settings.includePaid || !card.paid) && isEnglish(card)
}

export const DEFAULT_SETTINGS: BrpSettings = { includePaid: false }

/** Settings out of storage, whatever was kept there. */
export function settingsOf(v: unknown): BrpSettings {
  const o = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  return { includePaid: o.includePaid === true }
}
