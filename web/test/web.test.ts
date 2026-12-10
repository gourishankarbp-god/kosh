import { describe, expect, it } from 'vitest'
import { LocalDb, MemoryPersist, istMonth, firstKeptMonth } from '../src/db'
import { MemoryStore } from '../src/remote'
import { deriveKey, encrypt, decrypt, b64, encryptJson, CHECK_TEXT } from '../src/crypto'
import { parseCsv, parseByBalance, clean } from '../src/statement'
import { importRows } from '../src/importer'
import { mask, ask, ruleAnswer, firstJson, validateCat, audit, runTool, type LocalLlmProvider } from '../src/ai'
import { createLoan, loanMove, loanList, closeLoan, reopenLoan } from '../src/loans'
import { TABLES } from '../src/schema'
import { accounts, debitCards, resolveSpendAccount, monthTotals, txns, TYPES } from '../src/logic'
import { money, compact, moneySummary, budgetStatus, budgetImpact, thisMonth, nextDue, fyLabel, fyStart, upcomingBudgets, budgetStartChoices, addMonths } from '../src/logic'

async function space(store: MemoryStore, pass: string) {
  // What the phone writes when sync is first turned on.
  const salt = crypto.getRandomValues(new Uint8Array(16)); const key = await deriveKey(pass, salt)
  await store.upload('kosh-meta.json', new TextEncoder().encode(JSON.stringify({ format: 1, salt: b64(salt), iterations: 210000, check: b64(await encrypt(key, new TextEncoder().encode(CHECK_TEXT))) })))
  const now = Date.now()
  const changes = [
    { t: 'accounts', u: 'acct:cash', v: '0000000000001-0000-p1', r: { name: 'Cash', kind: 'CASH', bank: null, last4: null, openingBalancePaise: 50000, archived: 0 } },
    { t: 'accounts', u: 'acct:hdfc:4821:bank', v: '0000000000001-0001-p1', r: { name: 'HDFC ••4821', kind: 'BANK', bank: 'HDFC', last4: '4821', openingBalancePaise: 1000000, archived: 0 } },
    { t: 'categories', u: 'food', v: '0000000000001-0002-p1', r: { id: 'food', name: 'Food', parentId: null, kind: 'EXPENSE', icon: 'x', sortOrder: 1, hidden: 0, isFixed: 0 } },
    { t: 'categories', u: 'food.delivery', v: '0000000000001-0003-p1', r: { id: 'food.delivery', name: 'Delivery', parentId: 'food', kind: 'EXPENSE', icon: 'x', sortOrder: 2, hidden: 0, isFixed: 0 } },
    { t: 'categories', u: 'other', v: '0000000000001-0004-p1', r: { id: 'other', name: 'Other', parentId: null, kind: 'EXPENSE', icon: 'x', sortOrder: 3, hidden: 0, isFixed: 0 } },
    { t: 'categories', u: 'transfers', v: '0000000000001-0005-p1', r: { id: 'transfers', name: 'Transfers', parentId: null, kind: 'TRANSFER', icon: 'x', sortOrder: 4, hidden: 0, isFixed: 0 } },
    { t: 'categories', u: 'transfers.cash', v: '0000000000001-0006-p1', r: { id: 'transfers.cash', name: 'Cash withdrawal', parentId: 'transfers', kind: 'TRANSFER', icon: 'x', sortOrder: 5, hidden: 0, isFixed: 0 } },
    { t: 'merchants', u: 'swiggy', v: '0000000000001-0007-p1', r: { key: 'swiggy', displayName: 'Swiggy', categoryId: 'food.delivery', source: 'SEED', aliases: 'swiggy|bundl' } },
    { t: 'transactions', u: 't1', v: '0000000000002-0000-p1', r: { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 25000, dateMillis: now, accountId: 'acct:hdfc:4821:bank', accountLast4: '4821', merchantKey: 'swiggy', merchantName: 'Swiggy', categoryId: 'food.delivery', method: 'UPI', reference: '432112345678', note: null, confidence: 100, sources: 'SMS', linkedTxnId: null, createdAt: now, updatedAt: now, recurringId: null, toAccountId: null } },
  ]
  await store.upload('ops-p1-0000000001.kosh', await encryptJson(key, { format: 1, device: 'p1', seq: 1, createdAt: now, changes }))
}

describe('crypto', () => {
  it('round-trips and rejects a wrong key', async () => {
    const salt = new Uint8Array(16); const a = await deriveKey('one', salt); const b = await deriveKey('two', salt)
    const enc = await encrypt(a, new TextEncoder().encode('hello'))
    expect(new TextDecoder().decode(await decrypt(a, enc))).toBe('hello')
    await expect(decrypt(b, enc)).rejects.toThrow('Wrong sync passphrase')
  })
})

describe('sync between browsers and phone', () => {
  it('joins, merges newest-wins, deletes, and never echoes', async () => {
    const store = new MemoryStore(); await space(store, 'pw pw pw pw')
    const w1 = await LocalDb.open(new MemoryPersist()); const w2 = await LocalDb.open(new MemoryPersist())
    await expect(w1.connect(store, 'nope nope nope')).rejects.toThrow()
    expect(await w1.connect(store, 'pw pw pw pw')).toBe(9)
    await w2.connect(store, 'pw pw pw pw')
    expect(w1.outbox.size).toBe(0)
    w1.put('transactions', { note: 'first' }, 't1'); await w1.push(store)
    w2.put('transactions', { note: 'second' }, 't1'); await w2.push(store)
    await w1.pull(store); await w2.pull(store)
    expect(w1.get('transactions', 't1')!.note).toBe('second'); expect(w2.get('transactions', 't1')!.note).toBe('second')
    w2.remove('transactions', 't1'); await w2.push(store); await w1.pull(store)
    expect(w1.get('transactions', 't1')).toBeUndefined()
  })
  it('drops archived months locally but keeps their totals', async () => {
    const store = new MemoryStore(); await space(store, 'pw pw pw pw')
    const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw')
    const old = Date.now() - 400 * 86400000; const month = istMonth(old)
    expect(month < firstKeptMonth()).toBe(true)
    w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 999, dateMillis: old, method: 'CASH', sources: 'MANUAL' })
    w.apply([{ t: 'archive_index', u: month, v: '9999999999999-0000-p1', r: { month, income: 0, expense: 999, refunds: 0, invested: 0, transfers: 0, recurring: 0, quickCommerce: 0, categoryTotalsJson: '{}', transactionCount: 1, archivedAt: 1 } }])
    expect(w.rows('transactions').some(t => t.amountPaise === 999)).toBe(false)
    expect(w.get('archive_index', month)!.expense).toBe(999)
  })
})

describe('statements', () => {
  it('reads debit/credit columns and narrations', () => {
    const rows = parseCsv('Bank statement\nDate,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/10/25,UPI-SWIGGY-swiggy@icici-ICIC0000001-527312345678-Payment,0000527312345678,01/10/25,250.00,,10000.00\n02/10/25,"NEFT CR-ACME-SALARY",N1,02/10/25,,"85,000.00",95000\n')
    expect(rows).toHaveLength(2); expect(rows[0].debit).toBe(true); expect(rows[1].amountPaise).toBe(8500000)
    expect(clean(rows[0].narration)).toEqual({ name: 'SWIGGY', ref: '527312345678' })
  })
  it('reads free-form PDF lines by balance change', () => {
    const r = parseByBalance(['Opening Balance 10,000.00', '05-11-2025 UPI/ZEPTO/123 499.00 9,501.00', 'groceries', '06-11-2025 SALARY CREDIT 50,000.00 59,501.00'])
    expect(r).toHaveLength(2); expect(r[0]).toMatchObject({ amountPaise: 49900, debit: true }); expect(r[1]).toMatchObject({ amountPaise: 5000000, debit: false })
  })
  it('imports with merge against SMS and categorises from the merchant list', async () => {
    const store = new MemoryStore(); await space(store, 'pw pw pw pw')
    const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw')
    const d = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10).split('-').reverse().join('/')
    const rows = parseCsv(`Date,Narration,Ref,Withdrawal,Deposit\n${d},UPI-SWIGGY-x@icici-432112345678,1,250.00,\n${d},ATM WDL MG ROAD,2,2000.00,\n${d},UPI-BUNDL TECH-y@ybl-777712345678,3,180.00,\n`)
    const r = await importRows(w, rows, w.get('accounts', 'acct:hdfc:4821:bank') as any)
    expect(r).toMatchObject({ merged: 1, saved: 1 })
    const atm = w.rows('transactions').find(t => t.amountPaise === 200000)!
    expect(atm).toMatchObject({ type: 'TRANSFER', categoryId: 'transfers.cash', toAccountId: 'acct:cash' })
    expect(w.rows('transactions').find(t => t.amountPaise === 18000)).toMatchObject({ categoryId: 'food.delivery', status: 'POSTED' })
    const again = await importRows(w, rows, w.get('accounts', 'acct:hdfc:4821:bank') as any)
    expect(again.skipped).toBe(3)
  })
})

describe('money & plans', () => {
  it('formats Indian amounts', () => { expect(money(12345678)).toBe('₹1,23,456.78'); expect(compact(250000000)).toBe('₹25L') })
  it('computes balances with transfers', async () => {
    const store = new MemoryStore(); await space(store, 'pw pw pw pw')
    const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw')
    w.put('transactions', { type: 'TRANSFER', direction: 'DEBIT', status: 'POSTED', amountPaise: 200000, dateMillis: Date.now(), accountId: 'acct:hdfc:4821:bank', toAccountId: 'acct:cash', categoryId: 'transfers.cash', method: 'ATM', sources: 'MANUAL' })
    expect(moneySummary(w)).toMatchObject({ bank: 1000000 - 25000 - 200000, cash: 50000 + 200000 })
    w.put('budgets', { categoryId: 'food', monthlyLimitPaise: 100000, rollover: 0, startMonth: thisMonth() })
    expect(budgetStatus(w, thisMonth())[0]).toMatchObject({ spent: 25000, pct: 25 })
  })
  it('debits the food budget live from cash and SMS expenses, and previews the impact', async () => {
    const store = new MemoryStore(); await space(store, 'pw pw pw pw')
    const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw')
    w.put('budgets', { categoryId: 'food', monthlyLimitPaise: 1000000, rollover: 0, startMonth: thisMonth() })
    const cash = w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 300000, dateMillis: Date.now(), accountId: 'acct:cash', categoryId: 'food', method: 'CASH', sources: 'MANUAL' })
    expect(budgetStatus(w, thisMonth())[0]).toMatchObject({ spent: 325000, pct: 33 })
    // waiting in Review: not counted yet, shown as pending
    w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'NEEDS_REVIEW', amountPaise: 40000, dateMillis: Date.now(), accountId: 'acct:hdfc:4821:bank', categoryId: 'food', method: 'UPI', sources: 'SMS' })
    expect(budgetStatus(w, thisMonth())[0]).toMatchObject({ spent: 325000, pending: 40000 })
    // editing the cash entry must not count it twice
    expect(budgetImpact(w, [{ categoryId: 'food', amountPaise: 500000 }], thisMonth(), cash)[0]).toMatchObject({ before: 25000, after: 525000, pctAfter: 53 })
    expect(budgetImpact(w, [{ categoryId: 'other', amountPaise: 100 }], thisMonth())).toEqual([])
  })
  it('plans a budget that starts in a future month, and another device sees it from that month', async () => {
    const store = new MemoryStore(); await space(store, 'pw pw pw pw')
    const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw')
    const now = thisMonth(), next = addMonths(now, 1), later = addMonths(now, 3)
    w.put('budgets', { categoryId: 'food', monthlyLimitPaise: 1200000, rollover: 1, startMonth: later })
    w.put('budgets', { categoryId: 'other', monthlyLimitPaise: 500000, rollover: 0, startMonth: next })
    // not counted yet: this month's ₹250 Swiggy spend does not touch the food budget, and it is listed as starting later
    expect(budgetStatus(w, now)).toEqual([])
    expect(upcomingBudgets(w, now).map(b => [b.uid, b.startMonth])).toEqual([['other', next], ['food', later]])
    expect(budgetImpact(w, [{ categoryId: 'food', amountPaise: 100 }], now)).toEqual([])
    // from its start month it applies, with no carry-over from the months before it started
    expect(budgetStatus(w, addMonths(later, -1)).map(b => b.uid)).toEqual(['other'])
    expect(budgetStatus(w, later).find(b => b.uid === 'food')).toMatchObject({ available: 1200000, spent: 0 })
    expect(upcomingBudgets(w, later)).toEqual([])
    // a planned month shows the plain limit: carry-over is added only once the month begins
    expect(budgetStatus(w, addMonths(later, 1)).find(b => b.uid === 'food')).toMatchObject({ available: 1200000 })
    // choices run from this month up to two years ahead
    const ch = budgetStartChoices(now); expect(ch[0]).toBe(now); expect(ch).toHaveLength(25); expect(ch[24]).toBe(addMonths(now, 24))
    // the start month travels in the normal sync record, so another device (and the phone, which applies startMonth <= month) gets it unchanged
    await w.push(store)
    const w2 = await LocalDb.open(new MemoryPersist()); await w2.connect(store, 'pw pw pw pw')
    expect(w2.get('budgets', 'food')).toMatchObject({ categoryId: 'food', monthlyLimitPaise: 1200000, rollover: 1, startMonth: later })
    expect(budgetStatus(w2, now)).toEqual([])
  })
  it('dates', () => { expect(nextDue('2026-01-31', 'MONTHLY', '2026-02-10')).toBe('2026-02-28'); expect(fyLabel(fyStart('2026-02'))).toBe('FY 2025-26') })
})

describe('AI safety', () => {
  it('masks identifiers before text reaches the model', () => {
    const m = mask('Rs 500 from A/c 123456789012 to ravi@okhdfcbank ph 9876543210 OTP 4321')
    expect(m).not.toMatch(/123456789012|ravi@|9876543210|4321/)
  })
})

describe('loans and debit cards (phone-safe)', () => {
  const HDFC = 'acct:hdfc:4821:bank'
  async function open() { const store = new MemoryStore(); await space(store, 'pw pw pw pw'); const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw'); return w }
  const move = (accountId: string, amountPaise: number, note: string | null = null) => ({ amountPaise, dateMillis: Date.now(), accountId, method: 'UPI', note })

  it('lent money leaves the account, is not spending, and stays open until closed by hand', async () => {
    const w = await open(); const spent0 = monthTotals(w, thisMonth()).expense
    const uid = createLoan(w, 'LENT', 'Ravi', move(HDFC, 2000000, 'wedding'))
    expect(moneySummary(w).bank).toBe(1000000 - 25000 - 2000000)          // lent amount debited from the account
    expect(monthTotals(w, thisMonth()).expense).toBe(spent0)               // not counted as spending
    expect(accounts(w).some(a => a.uid === uid)).toBe(false)               // the loan book is not a real account
    expect(loanList(w)[0]).toMatchObject({ person: 'Ravi', kind: 'LENT', principal: 2000000, settled: 0, pending: 2000000, note: 'wedding', closed: false })
    loanMove(w, uid, 'LENT', 'Ravi', 'repayment', move(HDFC, 500000))      // part paid back
    expect(loanList(w)[0]).toMatchObject({ pending: 1500000, settled: 500000, closed: false })
    expect(moneySummary(w).bank).toBe(1000000 - 25000 - 1500000)
    closeLoan(w, uid)                                                      // closed manually, even though 15,000 is unpaid
    expect(loanList(w)[0]).toMatchObject({ closed: true, pending: 1500000 })
    reopenLoan(w, uid); expect(loanList(w)[0].closed).toBe(false)
  })

  it('borrowed money comes in, is not income, and paying back reduces what is owed', async () => {
    const w = await open()
    const uid = createLoan(w, 'BORROWED', 'Asha', move('acct:cash', 300000))
    expect(moneySummary(w).cash).toBe(50000 + 300000)
    expect(monthTotals(w, thisMonth()).income).toBe(0)
    loanMove(w, uid, 'BORROWED', 'Asha', 'repayment', move(HDFC, 100000))
    expect(loanList(w)[0]).toMatchObject({ kind: 'BORROWED', principal: 300000, settled: 100000, pending: 200000 })
  })

  it('a debit card spends from its linked bank account', async () => {
    const w = await open()
    const card = w.put('accounts', { name: 'HDFC debit ••1234', kind: 'WALLET', bank: 'debit:' + HDFC, last4: null, openingBalancePaise: 0, archived: 0 })
    expect(debitCards(w).map(a => a.uid)).toEqual([card]); expect(accounts(w).some(a => a.uid === card)).toBe(false)
    expect(resolveSpendAccount(w, card)).toMatchObject({ accountId: HDFC, accountLast4: '4821' })
    expect(resolveSpendAccount(w, HDFC)).toMatchObject({ accountId: HDFC })
    createLoan(w, 'LENT', 'Ravi', move(card, 100000))                      // lending through the card also comes out of the bank
    expect(moneySummary(w).bank).toBe(1000000 - 25000 - 100000)
    w.put('accounts', { archived: 1 }, HDFC)
    expect(resolveSpendAccount(w, card)).toMatchObject({ accountId: null, linkMissing: true })
  })

  it('writes only columns, account kinds and transaction types the current phone app already knows', async () => {
    const w = await open()
    const uid = createLoan(w, 'LENT', 'Ravi', move(HDFC, 100000)); loanMove(w, uid, 'LENT', 'Ravi', 'repayment', move(HDFC, 50000))
    w.put('accounts', { name: 'HDFC debit', kind: 'WALLET', bank: 'debit:' + HDFC, last4: null, openingBalancePaise: 0, archived: 0 })
    for (const t of ['accounts', 'transactions', 'audit_log']) for (const r of w.rows(t)) {
      const known = new Set(TABLES[t].cols.map(c => c.name))
      expect(Object.keys(r).filter(k => k !== 'uid' && !known.has(k))).toEqual([])
    }
    expect(txns(w).every(t => TYPES.includes(t.type))).toBe(true)
    expect(w.rows('accounts').every(a => ['BANK', 'CARD', 'WALLET', 'CASH'].includes(a.kind))).toBe(true)
    expect(txns(w).filter(t => t.accountId === uid || t.toAccountId === uid).every(t => t.categoryId === 'transfers.people' && t.type === 'TRANSFER')).toBe(true)
  })
})

// ====================================================================== Kosh 2.0
import { xirr, cagr, runway, groupBalances, settlePlan, equalShares, budgetTree, linkToLoan, unlinkLoan, suggestLoan, setLoanDue, loanDueRule, taxSectionOf, monthCalendar, investmentReturns } from '../src/v2'
import { guessMapping, applyMapping } from '../src/statement'
import { keyToPhrase, phraseToKey, deriveRawKey, unb64 } from '../src/crypto'
import { extractReceipt } from '../src/importer'
import { privacy, setPrivacy, istDate, fromIstDate } from '../src/logic'
import { V5_TABLES, TABLE_ORDER, REFS } from '../src/schema'

describe('2.0 schema (new tables only)', () => {
  it('adds the four v5 tables without touching existing columns', () => {
    for (const t of V5_TABLES) expect(TABLE_ORDER).toContain(t)
    expect(TABLES.accounts.cols.map(c => c.name)).toEqual(['name', 'kind', 'bank', 'last4', 'openingBalancePaise', 'archived'])
    expect(REFS.shared_entries).toEqual({ groupId: 'shared_groups', transactionId: 'transactions' })
  })
  it('re-sends v5 records weekly while the phone is still on 1.1, then stops', async () => {
    const store = new MemoryStore(); await space(store, 'pw pw pw pw'); const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw')
    const g = w.put('shared_groups', { name: 'Goa', members: 'You|Ravi', archived: 0, createdAt: 1 }); await w.sync(store)
    expect(w.outbox.size).toBe(0); expect(w.state.remoteSchema).toBe(4)
    w.state.v5RefreshAt = Date.now() - 8 * 86_400_000; w.keepV5Alive(); expect(w.outbox.has('shared_groups|' + g)).toBe(true)
    w.state.remoteSchema = 5; w.outbox.clear(); w.state.v5RefreshAt = 0; w.keepV5Alive(); expect(w.outbox.size).toBe(0)
    // A phone on 2.0 (schema 5) skips the 2.1 tables: those are re-sent until it says schema 6.
    const p = w.put('user_prefs', { key: 'smallTicketPaise', value: '30000' }); w.outbox.clear(); w.state.v5RefreshAt = 0; w.keepV5Alive()
    expect(w.outbox.has('user_prefs|' + p)).toBe(true); expect(w.outbox.has('shared_groups|' + g)).toBe(false)
    w.state.remoteSchema = 6; w.outbox.clear(); w.state.v5RefreshAt = 0; w.keepV5Alive(); expect(w.outbox.size).toBe(0)
  })
})

describe('recovery phrase', () => {
  it('is 24 BIP-39 words that give back the same key and unlock the space', async () => {
    const store = new MemoryStore(); await space(store, 'my pass phrase')
    const w = await LocalDb.open(new MemoryPersist())
    const phrase = await w.recoveryPhrase(store, 'my pass phrase')
    expect(phrase.split(' ')).toHaveLength(24)
    const meta = JSON.parse(new TextDecoder().decode(await store.download((await store.list('kosh-meta'))[0].id)))
    expect(Array.from(phraseToKey(phrase))).toEqual(Array.from(await deriveRawKey('my pass phrase', unb64(meta.salt))))
    expect(keyToPhrase(phraseToKey(phrase))).toBe(phrase)
    const fresh = await LocalDb.open(new MemoryPersist()); await fresh.connectWithPhrase(store, phrase)
    expect(fresh.rows('transactions')).toHaveLength(1)
    const words = phrase.split(' '); words[3] = words[3] === 'abandon' ? 'ability' : 'abandon'
    expect(() => phraseToKey(words.join(' '))).toThrow()
    await expect(w.recoveryPhrase(store, 'wrong')).rejects.toThrow()
  })
})

describe('returns, runway, tax', () => {
  it('XIRR and CAGR match known values', () => {
    const d = (s: string) => Date.parse(s + 'T00:00:00Z')
    // 1,00,000 in, 1,10,000 back exactly one year later = 10%
    expect(xirr([{ dateMillis: d('2025-01-01'), amountPaise: -10_000_000 }, { dateMillis: d('2026-01-01'), amountPaise: 11_000_000 }])!).toBeCloseTo(0.1, 4)
    // Excel XIRR reference example: -10000, 2750, 4250, 3250, 2750 → 37.34%
    const r = xirr([['2008-01-01', -1000000], ['2008-03-01', 275000], ['2008-10-30', 425000], ['2009-02-15', 325000], ['2009-04-01', 275000]].map(([t, v]) => ({ dateMillis: d(t as string), amountPaise: v as number })))!
    expect(r).toBeCloseTo(0.3734, 3)
    expect(cagr(10000, 20000, d('2020-01-01'), d('2025-01-01'))!).toBeCloseTo(0.1487, 3)
    expect(xirr([{ dateMillis: 1, amountPaise: -5 }])).toBeNull()
  })
  it('returns for a policy held to maturity', async () => {
    const w = await LocalDb.open(new MemoryPersist())
    const inv = w.put('investments', { kind: 'LIC', name: 'Jeevan', startDate: '2024-01-01', maturityDate: '2034-01-01', maturityAmountPaise: 15_000_000, status: 'ACTIVE', frequency: 'YEARLY', installmentPaise: 1_000_000 })
    for (let y = 2024; y <= 2026; y++) w.put('investment_entries', { investmentId: inv, kind: 'CONTRIBUTION', amountPaise: 1_000_000, dateMillis: fromIstDate(`${y}-01-01`) })
    const r = investmentReturns(w, w.get('investments', inv)!)!
    expect(r.paid).toBe(3_000_000); expect(r.received).toBe(15_000_000); expect(r.xirr!).toBeGreaterThan(0.1)
  })
  it('runway uses balances, recurring rules and day-to-day spending', async () => {
    const w = await LocalDb.open(new MemoryPersist())
    w.put('accounts', { name: 'Bank', kind: 'BANK', openingBalancePaise: 10_000_000, archived: 0 }, 'b')
    w.put('recurring_rules', { name: 'Rent', type: 'EXPENSE', amountPaise: 2_000_000, frequency: 'MONTHLY', startDate: istDate(Date.now() + 5 * 86_400_000), nextDueDate: '', active: 1 })
    w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 900_000, dateMillis: Date.now() - 86_400_000, accountId: 'b', categoryId: 'food' })
    const r = runway(w)
    expect(r.start).toBe(9_100_000); expect(r.dailySpend).toBe(10_000)
    expect(r.points[0]).toEqual({ days: 30, balance: 9_100_000 - 30 * 10_000 - 2_000_000 })
    expect(r.zeroInDays).not.toBeNull()
  })
  it('tax sections: own choice overrides the built-in suggestion and inherits from the parent', async () => {
    const w = await LocalDb.open(new MemoryPersist())
    w.put('categories', { id: 'insurance', name: 'Insurance', parentId: null, kind: 'EXPENSE' }); w.put('categories', { id: 'insurance.health', name: 'Health', parentId: 'insurance', kind: 'EXPENSE' })
    w.put('categories', { id: 'education', name: 'Education', parentId: null, kind: 'EXPENSE' }); w.put('categories', { id: 'education.books', name: 'Books', parentId: 'education', kind: 'EXPENSE' })
    expect(taxSectionOf(w, 'insurance.health')).toBe('80D'); expect(taxSectionOf(w, 'education.books')).toBe('80C')
    w.put('category_tax', { categoryId: 'education.books', section: '' }); expect(taxSectionOf(w, 'education.books')).toBeNull()
    w.put('category_tax', { categoryId: 'insurance.health', section: '80C' }); expect(taxSectionOf(w, 'insurance.health')).toBe('80C')
  })
})

describe('shared bills', () => {
  it('splits, nets to zero and settles with the fewest payments', () => {
    expect(equalShares(['You', 'A', 'B'], 1000)).toEqual({ You: 334, A: 333, B: 333 })
    const entries = [
      { paidBy: 'You', amountPaise: 3000, shares: JSON.stringify({ You: 1000, A: 1000, B: 1000 }) },
      { paidBy: 'A', amountPaise: 600, shares: JSON.stringify({ You: 200, A: 200, B: 200 }) },
      { paidBy: 'B', amountPaise: 300, isSettlement: 1, settleTo: 'You', shares: '{}' },
    ] as any
    const net = groupBalances(entries, ['You', 'A', 'B'])
    expect([...net.values()].reduce((a, b) => a + b, 0)).toBe(0)
    expect(net.get('You')).toBe(1500); expect(net.get('A')).toBe(-600); expect(net.get('B')).toBe(-900)
    expect(settlePlan(net)).toEqual([{ from: 'B', to: 'You', amountPaise: 900 }, { from: 'A', to: 'You', amountPaise: 600 }])
  })
})

describe('budgets for subcategories', () => {
  it('groups sub-budgets under the main one and shows the unallocated rest', async () => {
    const w = await LocalDb.open(new MemoryPersist())
    w.put('categories', { id: 'food', name: 'Food', parentId: null, kind: 'EXPENSE' }); w.put('categories', { id: 'food.delivery', name: 'Delivery', parentId: 'food', kind: 'EXPENSE' })
    w.put('budgets', { categoryId: 'food', monthlyLimitPaise: 1_000_000, rollover: 0, startMonth: thisMonth() })
    w.put('budgets', { categoryId: 'food.delivery', monthlyLimitPaise: 200_000, rollover: 0, startMonth: thisMonth() })
    w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 235_000, dateMillis: Date.now(), categoryId: 'food.delivery' })
    const { tops } = budgetTree(w, thisMonth())
    expect(tops).toHaveLength(1); expect(tops[0].spent).toBe(235_000); expect(tops[0].subs[0].spent).toBe(235_000); expect(tops[0].subs[0].pct).toBe(118); expect(tops[0].rest).toBe(800_000)
  })
})

describe('transfers and loans (December)', () => {
  const HDFC = 'acct:hdfc:4821:bank'
  async function open() { const store = new MemoryStore(); await space(store, 'pw pw pw pw'); const w = await LocalDb.open(new MemoryPersist()); await w.connect(store, 'pw pw pw pw'); return w }
  it('links an SMS payment to a loan (no longer spending) and unlinks it exactly', async () => {
    const w = await open()
    const loan = createLoan(w, 'BORROWED', 'Ravi', { amountPaise: 1_200_000, dateMillis: Date.now(), accountId: HDFC, method: 'UPI', note: null })
    const t = w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 400_000, dateMillis: Date.now(), accountId: HDFC, merchantName: 'RAVI KUMAR', categoryId: 'other', sources: 'SMS' })
    expect(suggestLoan(w, w.get('transactions', t) as any)?.uid).toBe(loan)
    const spent = monthTotals(w, thisMonth()).expense
    linkToLoan(w, t, loan)
    expect(monthTotals(w, thisMonth()).expense).toBe(spent - 400_000)
    expect(loanList(w).find(l => l.uid === loan)!.pending).toBe(800_000)
    expect(unlinkLoan(w, t)).toBe(true)
    expect(w.get('transactions', t)).toMatchObject({ type: 'EXPENSE', accountId: HDFC, toAccountId: null, categoryId: 'other' })
    expect(loanList(w).find(l => l.uid === loan)!.pending).toBe(1_200_000)
  })
  it('a loan due date is a one-time recurring rule the phone already reminds about', async () => {
    const w = await open()
    const loan = createLoan(w, 'BORROWED', 'Anil', { amountPaise: 50_000, dateMillis: Date.now(), accountId: HDFC, method: 'UPI', note: null })
    setLoanDue(w, loan, 'BORROWED', 'Anil', '2027-01-15', 50_000)
    expect(loanDueRule(w, loan)).toMatchObject({ frequency: 'ONE_TIME', startDate: '2027-01-15', name: 'Pay back Anil', accountId: loan, type: 'TRANSFER' })
    expect(monthCalendar(w, '2027-01').map(x => x.kind)).toContain('loan')
    setLoanDue(w, loan, 'BORROWED', 'Anil', null, 0); expect(loanDueRule(w, loan)).toBeUndefined()
  })
})

describe('import wizard', () => {
  it('guesses columns and lets you override them', () => {
    const grid = [['Statement of account'], ['Tran Date', 'Remarks', 'Amount', 'Type', 'Bal'], ['03/11/2026', 'UPI-SWIGGY-xyz', '250.00', 'DR', '9750'], ['04/11/2026', 'SALARY', '50000', 'CR', '59750']]
    const m = guessMapping(grid)!
    expect(m).toMatchObject({ headerRow: 1, date: 0, desc: 1, amount: 2, drcr: 3 })
    expect(applyMapping(grid, m).map(r => [r.amountPaise, r.debit])).toEqual([[25000, true], [5000000, false]])
    const odd = [['When', 'What', 'Out', 'In'], ['05-11-2026', 'Coffee', '120', ''], ['06-11-2026', 'Refund', '', '80']]
    expect(guessMapping(odd)).toBeNull()
    expect(applyMapping(odd, { headerRow: 0, date: 0, desc: 1, debit: 2, credit: 3, amount: -1, drcr: -1, ref: -1, balance: -1 }).map(r => [r.amountPaise, r.debit])).toEqual([[12000, true], [8000, false]])
  })
  it('reads totals from receipt text', () => {
    const r = extractReceipt('MTR RESTAURANT\nLalbagh Road\nTAX INVOICE\nDate: 05/12/2026\nMasala Dosa 1 120.00\nSub Total 240.00\nCGST 6.00\nGrand Total 252.00\nThank you')
    expect(r).toEqual({ amountPaise: 25200, date: '2026-12-05', merchant: 'MTR RESTAURANT' })
  })
})

describe('privacy mode', () => {
  it('masks every amount', () => { setPrivacy(true); expect(money(12345)).toBe('₹ ••••'); expect(compact(100)).toBe('₹ ••••'); setPrivacy(false); expect(money(12345)).toBe('₹123.45') })
})

describe('on-device AI agents (model mocked)', () => {
  async function data() {
    const w = await LocalDb.open(new MemoryPersist())
    w.put('categories', { id: 'food', name: 'Food & Dining', parentId: null, kind: 'EXPENSE' }); w.put('categories', { id: 'food.delivery', name: 'Delivery', parentId: 'food', kind: 'EXPENSE' })
    w.put('accounts', { name: 'HDFC', kind: 'BANK', openingBalancePaise: 500_000, archived: 0 }, 'b')
    w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 45_000, dateMillis: Date.now(), accountId: 'b', categoryId: 'food.delivery', merchantName: 'Swiggy' })
    return w
  }
  const fake = (replies: string[]): LocalLlmProvider & { seen: string[] } => ({ state: { kind: 'Ready', model: 'test' }, seen: [] as string[], async generate(_s, msgs) { this.seen.push(msgs.at(-1)!.content); return replies.shift() ?? '{"answer":"done"}' } })
  it('runs the tool loop: the model asks for a tool, gets real numbers, then answers', async () => {
    const w = await data()
    const p = fake(['{"tool":"getSpendingByCategory","args":{"startDate":"' + thisMonth() + '-01","endDate":"' + istDate(Date.now()) + '"}}', 'Sure: {"answer":"You spent ₹450 on Food & Dining."}'])
    const r = await ask(w, 'How much on food this month?', p)
    expect(r).toEqual({ answer: 'You spent ₹450 on Food & Dining.', tools: ['getSpendingByCategory'], local: false })
    expect(p.seen[1]).toContain('"totalSpent":450')
  })
  it('falls back to rules with no model, and on nonsense output', async () => {
    const w = await data()
    expect((await ask(w, 'What are my balances?', null)).answer).toContain('HDFC: ₹4,550')
    expect((await ask(w, 'Compare my dining spend this month vs last month', fake(['{"tool":"nope"}', '{']))).tools).toContain('getSpendingByCategory')
    expect(ruleAnswer(w, 'bills due in the next 15 days').tools).toEqual(['getUpcomingBills'])
  })
  it('tools are read-only and capped', async () => {
    const w = await data(); const before = JSON.stringify(w.rows('transactions'))
    expect((runTool(w, 'searchTransactions', { query: '', limit: 500 }) as any).results.length).toBeLessThanOrEqual(20)
    expect(runTool(w, 'deleteEverything', {})).toEqual({ error: 'Unknown tool deleteEverything' })
    expect(JSON.stringify(w.rows('transactions'))).toBe(before)
  })
  it('categoriser output is strict JSON, known categories only, and always below auto-save confidence', async () => {
    const w = await data()
    expect(firstJson('x {"merchant":"Swiggy","category":"food.delivery","confidence":97} y')).toEqual({ merchant: 'Swiggy', category: 'food.delivery', confidence: 97 })
    expect(validateCat(w, { merchant: 'Swiggy', category: 'food.delivery', confidence: 97 })).toEqual({ merchant: 'Swiggy', categoryId: 'food.delivery', confidence: 79 })
    expect(validateCat(w, { merchant: 'X', category: 'made.up', confidence: 90 })).toBeNull()
  })
  it('auditor flags double charges, price hikes and spikes', async () => {
    const w = await LocalDb.open(new MemoryPersist()); const now = Date.now(); const day = 86_400_000
    const e = (amt: number, at: number, m: string, cat = 'subscriptions') => w.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: amt, dateMillis: at, merchantName: m, categoryId: cat })
    e(64900, now - 95 * day, 'Netflix'); e(64900, now - 65 * day, 'Netflix'); e(64900, now - 35 * day, 'Netflix'); e(79900, now - 2 * day, 'Netflix')
    e(120000, now - 3 * day, 'Amazon', 'shopping'); e(120000, now - 2 * day, 'Amazon', 'shopping')
    const f = audit(w, now)
    expect(f.map(x => x.kind).sort()).toEqual(expect.arrayContaining(['duplicate', 'price_hike']))
  })
})
