import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { LocalDb, MemoryPersist } from '../src/db'
import type { RemoteStore } from '../src/remote'

const dir = path.resolve(__dirname, '../../build/cross-drive')
class FolderStore implements RemoteStore {
  async list(p: string) { return fs.readdirSync(dir).filter(n => n.startsWith(p)).sort().map(n => ({ id: n, name: n })) }
  async download(id: string) { return new Uint8Array(fs.readFileSync(path.join(dir, id))) }
  async upload(name: string, b: Uint8Array, existing?: string) { fs.writeFileSync(path.join(dir, existing ?? name), b); return { id: existing ?? name, name } }
  async remove(id: string) { fs.rmSync(path.join(dir, id)) }
}

describe.runIf(process.env.KOSH_CROSS === 'web')('phone <-> web', () => {
  it('reads the phone data and writes changes the phone can apply', async () => {
    const store = new FolderStore()
    const db = await LocalDb.open(new MemoryPersist())
    await db.connect(store, 'cross platform passphrase')
    const t = db.rows('transactions').find(x => x.amountPaise === 25000)!
    expect(t.categoryId).toBe('food.delivery')
    const acct = db.get('accounts', t.accountId)!
    expect(acct.last4).toBe('4821')
    expect(db.rows('categories').length).toBeGreaterThan(50)
    db.put('transactions', { note: 'edited on the web', updatedAt: Date.now() }, t.uid)
    const id = db.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 1234500, dateMillis: Date.now(), accountId: acct.uid, merchantName: 'Web shop', categoryId: 'shopping', method: 'CARD', sources: 'MANUAL', confidence: 100, createdAt: Date.now(), updatedAt: Date.now() })
    db.put('transaction_splits', { transactionId: id, categoryId: 'shopping.clothing', amountPaise: 1000000 })
    db.put('transaction_splits', { transactionId: id, categoryId: 'food.restaurants', amountPaise: 234500 })
    db.put('budgets', { categoryId: 'food', monthlyLimitPaise: 500000, rollover: 0, startMonth: '2026-01' })
    // Kosh 2.0/2.1: the phone wrote schema 6; the web's shared bills, tax sections, attachments, a loan,
    // card details and shared preferences reach it.
    await db.readSchema(store); expect(db.state.remoteSchema).toBe(6)
    db.put('card_profiles', { accountId: acct.uid, creditLimitPaise: 20000000, statementDay: 5, dueDay: 25, statementDate: null, statementBalancePaise: null, totalDuePaise: 4500000, minDuePaise: 225000, dueDate: '2026-12-25', updatedAt: Date.now() })
    db.put('user_prefs', { key: 'smallTicketPaise', value: '30000' })
    db.put('category_profiles', { categoryId: 'shopping', spendClass: 'DISCRETIONARY' })
    const g = db.put('shared_groups', { name: 'Goa trip', members: 'You|Ravi', archived: 0, createdAt: Date.now() })
    db.put('shared_entries', { groupId: g, dateMillis: Date.now(), description: 'Hotel', paidBy: 'You', amountPaise: 600000, shares: JSON.stringify({ You: 300000, Ravi: 300000 }), isSettlement: 0, settleTo: null, transactionId: id, createdAt: Date.now() })
    db.put('category_tax', { categoryId: 'shopping.clothing', section: '80G' })
    db.put('attachments', { transactionId: id, name: 'bill.jpg', mime: 'image/jpeg', sizeBytes: 3, fileKey: 'att-cross', addedAt: Date.now(), kind: 'RECEIPT' }) // "kind": a column only another build has
    await db.uploadDocument(store, 'att-cross', new Uint8Array([1, 2, 3]))
    const { createLoan } = await import('../src/loans'); const { linkToLoan } = await import('../src/v2')
    const loan = createLoan(db, 'BORROWED', 'Ravi', { amountPaise: 1000000, dateMillis: Date.now(), accountId: acct.uid, method: 'UPI', note: null })
    const pay = db.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: 400000, dateMillis: Date.now(), accountId: acct.uid, merchantName: 'RAVI', categoryId: 'other', method: 'UPI', sources: 'SMS', confidence: 100, createdAt: Date.now(), updatedAt: Date.now() })
    linkToLoan(db, pay, loan)
    expect(await db.push(store)).toBeGreaterThanOrEqual(12)
    // The recovery phrase opens the same space.
    const phrase = await db.recoveryPhrase(store, 'cross platform passphrase')
    fs.writeFileSync(path.join(dir, '..', 'cross-phrase.txt'), phrase)
    const other = await LocalDb.open(new MemoryPersist()); await other.connectWithPhrase(store, phrase)
    expect(other.rows('transactions').some(x => x.merchantName === 'Web shop')).toBe(true)
  })
})
