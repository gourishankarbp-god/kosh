import { mergeDuplicate, type Txn } from '../src/logic'
import { applyMap, csvRows, guessMap, parseCsv } from '../src/statement'
import { parseReceipt } from '../src/receipt'
import { readFileSync } from 'node:fs'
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

import { calendar, forecast, averageDaily, splitEqual, splitWeighted, balances, simplify, type Flow } from '../src/planning'

describe('planning (same cases as PlanningTest.kt)', () => {
  const today = '2026-12-07'
  const flow = (key: string, amt: number, income: boolean, start: string, frequency: string, next = start): Flow => ({ key, name: key, amountPaise: amt, income, start, frequency, nextDue: next })
  it('calendar places bills on their days', () => {
    const rent = flow('rent', 2_500_000, false, '2026-01-05', 'MONTHLY', '2026-12-05'), emi = flow('emi', 1_200_000, false, '2026-01-31', 'MONTHLY', '2027-01-31'), lic = flow('lic', 600_000, false, '2026-03-15', 'QUARTERLY', '2026-12-15')
    expect([...calendar([rent, emi, lic], '2027-02').keys()]).toEqual([5, 28])
    expect([...calendar([rent, lic], '2027-03').keys()]).toEqual([5, 15])
  })
  it('runway adds income, takes bills and daily spend', () => {
    const salary = flow('salary', 10_000_000, true, '2026-01-01', 'MONTHLY', '2027-01-01'), rent = flow('rent', 3_000_000, false, '2026-01-10', 'MONTHLY', '2026-12-10')
    const daily = averageDaily(9_000_000, 90)
    const f = forecast(8_000_000, today, [salary, rent], daily)
    expect(f.at(3)).toBe(4_700_000); expect(f.at(30)).toBe(8_000_000 - 30 * 100_000 - 3_000_000 + 10_000_000)
    expect(f.lowestOn).toBe('2026-12-31'); expect(f.runsOutOn).toBeNull()
    expect(forecast(500_000, today, [rent], daily, 90).runsOutOn).toBe('2026-12-10')
    expect(forecast(5_000_000, today, [flow('r', 1_000_000, false, '2026-01-01', 'MONTHLY', '2026-12-01')], 0, 10).at(0)).toBe(4_000_000)
  })
  it('splits add up and balances simplify', () => {
    expect(splitEqual(1000, 3)).toEqual([334, 333, 333]); expect(splitWeighted(1000, [50, 25, 25])).toEqual([500, 250, 250])
    expect(splitWeighted(1001, [1, 1, 1]).reduce((a, b) => a + b)).toBe(1001)
    const bills = [{ paidBy: null, totalPaise: 90_000, shares: [{ personId: null, paise: 30_000 }, { personId: 'a', paise: 30_000 }, { personId: 'b', paise: 30_000 }] },
      { paidBy: 'a', totalPaise: 30_000, shares: [{ personId: 'a', paise: 15_000 }, { personId: 'b', paise: 15_000 }] }]
    const net = balances(bills, [])
    expect(Object.fromEntries(net)).toEqual({ '': 60_000, a: -15_000, b: -45_000 })
    expect(simplify(net)).toEqual([{ from: 'b', to: null, paise: 45_000 }, { from: 'a', to: null, paise: 15_000 }])
    expect(simplify(balances(bills, [{ from: 'b', to: null, paise: 45_000 }]))).toEqual([{ from: 'a', to: null, paise: 15_000 }])
  })
})

import { budgetStatus, thisMonth, addMonths } from '../src/logic'
import { fromIstDate } from '../src/logic'

describe('budget rollover both ways (same as Metrics.budgetAvailable)', () => {
  it('adds what was left and takes off what was overspent, never below zero', async () => {
    const db = await LocalDb.open(new MemoryPersist())
    db.put('categories', { id: 'food', name: 'Food', parentId: null, kind: 'EXPENSE', icon: 'x', sortOrder: 1, hidden: 0, isFixed: 0 }, 'food')
    const prev = addMonths(thisMonth(), -1)
    db.put('budgets', { categoryId: 'food', monthlyLimitPaise: 1_000_000, rollover: 1, startMonth: prev }, 'food')
    const spend = (p: number) => db.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: p, dateMillis: fromIstDate(prev + '-10'), categoryId: 'food', method: 'UPI', sources: 'MANUAL' })
    const t = spend(750_000)
    expect(budgetStatus(db, thisMonth())[0].available).toBe(1_250_000)
    db.put('transactions', { amountPaise: 1_200_000 }, t)
    expect(budgetStatus(db, thisMonth())[0].available).toBe(800_000)
    db.put('transactions', { amountPaise: 2_500_000 }, t)
    expect(budgetStatus(db, thisMonth())[0].available).toBe(0)
  })
})

// ---------------------------------------------------------------- receipts (same fixtures as ReceiptParserTest.kt)
describe('receipt reading', () => {
  const fixtures = JSON.parse(readFileSync(new URL('../../shared-fixtures/receipts.json', import.meta.url), 'utf8'))
  for (const f of fixtures) it(f.name, () => {
    expect(parseReceipt(f.text)).toEqual({ merchant: f.merchant, date: f.date, totalPaise: f.total })
  })
})

// ---------------------------------------------------------------- column mapping (same fixture as ColumnMapTest.kt)
describe('statement column map', () => {
  const fx = JSON.parse(readFileSync(new URL('../../shared-fixtures/columnmap.json', import.meta.url), 'utf8'))
  const rows = csvRows(fx.csv)
  it('reads any layout with an explicit map', () => {
    expect(guessMap(rows)).toBeNull()
    const got = applyMap(rows, fx.map).map(r => ({ date: new Date(r.dateMillis + 330 * 60_000).toISOString().slice(0, 10), narration: r.narration, amountPaise: r.amountPaise, debit: r.debit, reference: r.reference }))
    expect(got).toEqual(fx.rows)
    expect(applyMap(rows, { ...fx.map, signed: false }).map(r => r.debit)).toEqual(fx.unsignedDebits)
  })
  it('still guesses bank statements', () => {
    const csv = 'Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/11/26,UPI-SWIGGY-527312345678,0000527312345678,486.00,,10000.00\n02/11/26,NEFT CR-ACME,N123456789,,185000.00,195000.00'
    const g = guessMap(csvRows(csv))!
    expect([g.header, g.debit, g.credit]).toEqual([0, 3, 4])
    expect(parseCsv(csv).map(r => r.debit)).toEqual([true, false])
  })
})

// ---------------------------------------------------------------- duplicate merge (same rule as DuplicateMergeTest.kt)
describe('duplicate merge', () => {
  const base = { uid: 'a', type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 48600, dateMillis: 1, accountId: 'a1', accountLast4: '4821', merchantKey: null, merchantName: null, categoryId: 'other', method: 'UPI', reference: null, note: null, confidence: 100, sources: 'SMS', linkedTxnId: null, createdAt: 1, updatedAt: 1, recurringId: null, toAccountId: null } as unknown as Txn
  it('fills gaps only', () => {
    const dup = { ...base, uid: 'b', sources: 'NOTIFICATION,SMS', merchantName: 'Swiggy', categoryId: 'food.delivery', reference: '527312345678', note: 'dinner', accountId: 'a2', amountPaise: 99 } as Txn
    expect(mergeDuplicate(base, dup)).toEqual({ sources: 'SMS,NOTIFICATION', reference: '527312345678', note: 'dinner', merchantName: 'Swiggy', merchantKey: null, accountId: 'a1', accountLast4: '4821', categoryId: 'food.delivery' })
    expect(mergeDuplicate({ ...base, categoryId: 'groceries' } as Txn, dup).categoryId).toBe('groceries')
  })
})
