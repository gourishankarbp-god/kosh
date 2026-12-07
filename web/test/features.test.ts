import { describe, expect, it, afterEach } from 'vitest'
import { money, compact, setAmountsHidden, MASKED } from '../src/logic'

describe('privacy mode', () => {
  afterEach(() => setAmountsHidden(false))
  it('masks every displayed amount but not raw values', () => {
    setAmountsHidden(true)
    expect(money(12345678)).toBe(MASKED); expect(compact(250000000)).toBe(MASKED)
    expect(money(12345678, { raw: true })).toBe('₹1,23,456.78')
    setAmountsHidden(false)
    expect(money(12345678)).toBe('₹1,23,456.78')
  })
})

import { keyToWords, wordsToKey, InvalidPhrase } from '../src/recovery'
import { LocalDb, MemoryPersist } from '../src/db'
import { MemoryStore } from '../src/remote'
import { deriveKey, encrypt, b64, encryptJson, CHECK_TEXT, WrongPassphrase } from '../src/crypto'

describe('recovery phrase (BIP-39, same as RecoveryPhrase.kt)', () => {
  it('matches the official vectors', async () => {
    expect((await keyToWords(new Uint8Array(32))).join(' ')).toBe([...Array(23).fill('abandon'), 'art'].join(' '))
    expect((await keyToWords(new Uint8Array(32).fill(0x7f))).join(' ')).toBe('legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title')
    expect((await keyToWords(new Uint8Array(32).fill(0xff))).join(' ')).toBe([...Array(23).fill('zoo'), 'vote'].join(' '))
    expect(Array.from(await wordsToKey('letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless'))).toEqual(Array(32).fill(0x80))
  })
  it('round-trips, forgives spacing/case/prefixes, rejects typos', async () => {
    const key = crypto.getRandomValues(new Uint8Array(32)); const w = await keyToWords(key)
    expect(await wordsToKey(w.join(',\n').toUpperCase())).toEqual(key)
    expect(await wordsToKey(w.map(x => x.slice(0, 4)).join(' '))).toEqual(key)
    await expect(wordsToKey(w.slice(1).join(' '))).rejects.toBeInstanceOf(InvalidPhrase)
    await expect(wordsToKey(['zzzz', ...w.slice(1)].join(' '))).rejects.toBeInstanceOf(InvalidPhrase)
  })
  it('a browser joins the phone\'s Drive data with the 24 words, and can show them from the passphrase', async () => {
    const store = new MemoryStore(); const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await deriveKey('correct horse', salt, true); const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key))
    await store.upload('kosh-meta.json', new TextEncoder().encode(JSON.stringify({ format: 1, salt: b64(salt), iterations: 210000, check: b64(await encrypt(key, new TextEncoder().encode(CHECK_TEXT))) })))
    await store.upload('ops-p1-0000000001.kosh', await encryptJson(key, { format: 1, device: 'p1', seq: 1, createdAt: 1, changes: [
      { t: 'accounts', u: 'acct:cash', v: '0000000000001-0000-p1', r: { name: 'Cash', kind: 'CASH', bank: null, last4: null, openingBalancePaise: 50000, archived: 0 } }] }))
    const words = (await keyToWords(raw)).join(' ')
    expect((await keyToWords(await LocalDb.exportKey(store, 'correct horse'))).join(' ')).toBe(words)
    await expect(LocalDb.exportKey(store, 'wrong')).rejects.toBeInstanceOf(WrongPassphrase)
    const db = await LocalDb.open(new MemoryPersist())
    await db.connectWithKey(store, await wordsToKey(words))
    expect(db.get('accounts', 'acct:cash')?.openingBalancePaise).toBe(50000)
    await expect((await LocalDb.open(new MemoryPersist())).connectWithKey(store, new Uint8Array(32))).rejects.toBeInstanceOf(WrongPassphrase)
  })
})
