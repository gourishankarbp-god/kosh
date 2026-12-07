// The 256-bit sync key written as 24 words (BIP-39 English list, standard checksum). Same as RecoveryPhrase.kt.
// The words ARE the key: they open the synced data without the passphrase. Never sent anywhere.
import list from './bip39-english.txt?raw'

export const WORDS = list.split('\n').map(w => w.trim()).filter(Boolean)
const INDEX = new Map(WORDS.map((w, i) => [w, i]))
export class InvalidPhrase extends Error {}

const sha256first = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b))[0]

export async function keyToWords(key: Uint8Array): Promise<string[]> {
  if (key.length !== 32) throw new Error('Sync key must be 32 bytes')
  const bits: number[] = []
  key.forEach(b => { for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1) })
  const cs = await sha256first(key); for (let i = 7; i >= 0; i--) bits.push((cs >> i) & 1)
  return Array.from({ length: 24 }, (_, w) => WORDS[bits.slice(w * 11, w * 11 + 11).reduce((a, b) => (a << 1) | b, 0)])
}

export function splitPhrase(phrase: string) { return phrase.toLowerCase().split(/[\s,;.]+/).filter(Boolean) }

/** Accepts any spacing/case and unique 4-letter prefixes. Throws InvalidPhrase with a readable message. */
export async function wordsToKey(phrase: string): Promise<Uint8Array> {
  const list = splitPhrase(phrase)
  if (list.length !== 24) throw new InvalidPhrase(`The recovery phrase has 24 words; found ${list.length}.`)
  const bits: number[] = []
  list.forEach((word, w) => {
    let i = INDEX.get(word)
    if (i === undefined && word.length >= 4) { const m = WORDS.filter(x => x.startsWith(word)); if (m.length === 1) i = INDEX.get(m[0]) }
    if (i === undefined) throw new InvalidPhrase(`Word ${w + 1} ("${word}") is not in the recovery word list.`)
    for (let b = 10; b >= 0; b--) bits.push((i >> b) & 1)
  })
  const key = new Uint8Array(32).map((_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0))
  const got = bits.slice(256).reduce((a, b) => (a << 1) | b, 0)
  if (got !== await sha256first(key)) throw new InvalidPhrase('The words are not in the right order or one is mistyped (checksum failed).')
  return key
}
