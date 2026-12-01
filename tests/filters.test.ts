import { assert, test } from 'orca/testing'
import { allowed, foreignPub, isEnglish, isEnglishCode, looksForeign, settingsOf } from '../src/filters.ts'
import { card, pub } from './fixtures.ts'

const P = pub('P', 'https://p.substack.com')

test('English language codes are told from the rest', () => {
  assert.ok(isEnglishCode('en'))
  assert.ok(isEnglishCode('en-US'))
  assert.ok(isEnglishCode('EN_gb'))
  assert.ok(!isEnglishCode('es'))
  assert.ok(!isEnglishCode('eng-ish'))
})

test('titles in other languages look foreign, English ones and short ones do not', () => {
  assert.ok(looksForeign('Por qué la inteligencia artificial no es el futuro'))
  assert.ok(looksForeign('Pourquoi les marchés sont dans une impasse'))
  assert.ok(looksForeign('Warum die Wirtschaft nicht wächst und was wir tun können'))
  assert.ok(looksForeign('O que aconteceu com a economia do Brasil em 2026'))
  assert.ok(looksForeign('Почему экономика растёт медленно'))
  assert.ok(looksForeign('人工知能の未来について'))
  assert.ok(!looksForeign('Why the AI boom is not a bubble'))
  assert.ok(!looksForeign('The case for de-growth in La Paz'))
  assert.ok(!looksForeign('A café à la carte: the menu of the future'))
  assert.ok(!looksForeign('Notes'))
  assert.ok(!looksForeign('Déjà vu'))
})

test("a post's language is Substack's when it says one, its title's when it does not", () => {
  assert.ok(isEnglish(card('https://p.substack.com/p/a', P, { lang: 'en', title: 'Hello there, how are you' })))
  assert.ok(!isEnglish(card('https://p.substack.com/p/b', P, { lang: 'es', title: 'A thing' })))
  assert.ok(!isEnglish(card('https://p.substack.com/p/c', { ...P, lang: 'fr' }, { title: 'A thing' })))
  // set to English, written in Spanish
  assert.ok(!isEnglish(card('https://p.substack.com/p/d', P, { lang: 'en', title: 'Qué pasa con la economía', subtitle: 'Una mirada a los datos del mes' })))
  assert.ok(isEnglish(card('https://p.substack.com/p/e', P, { title: 'Nobody says a language here' })))
  assert.ok(foreignPub({ ...P, lang: 'de' }))
  assert.ok(!foreignPub({ ...P, lang: 'en' }))
  assert.ok(!foreignPub(P))
})

test('paid posts are allowed only when the setting asks for them, and settings default to off', () => {
  const paid = card('https://p.substack.com/p/paid', P, { paid: true, title: 'The deep dive on the economy' })
  assert.ok(!allowed(paid, { includePaid: false }))
  assert.ok(allowed(paid, { includePaid: true }))
  assert.deepEqual(settingsOf(null), { includePaid: false })
  assert.deepEqual(settingsOf({ includePaid: 'yes' }), { includePaid: false })
  assert.deepEqual(settingsOf({ includePaid: true }), { includePaid: true })
})
