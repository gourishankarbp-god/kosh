import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { LocalDb, MemoryPersist } from '../src/db'
import type { RemoteStore } from '../src/remote'
import { keyToWords } from '../src/recovery'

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
    // Schema 4 from the phone: shared bill with shares, receipt attachment.
    const ravi = db.rows('people').find(p => p.name === 'Ravi')!
    const bill = db.rows('shared_bills').find(b => b.title === 'Goa villa')!
    expect(bill.paidById).toBeNull()
    expect(db.rows('shared_bill_shares').filter(s => s.billId === bill.uid).map(s => s.personId).sort()).toEqual([null, ravi.uid].sort())
    expect(db.rows('attachments').map(a => [a.transactionId, a.fileKey])).toEqual([[t.uid, 'k-phone.jpg']])
    // ...and written here for the phone.
    db.put('settlements', { fromPersonId: ravi.uid, toPersonId: null, amountPaise: 150000, dateMillis: Date.now(), transactionId: null, note: null })
    const meera = db.put('people', { name: 'Meera', note: null, archived: 0, createdAt: Date.now() })
    const dinner = db.put('shared_bills', { title: 'Dinner', groupName: null, dateMillis: Date.now(), totalPaise: 2000, paidById: meera, splitMode: 'EQUAL', transactionId: null, note: null, createdAt: Date.now() })
    db.put('shared_bill_shares', { billId: dinner, personId: null, sharePaise: 1000 }); db.put('shared_bill_shares', { billId: dinner, personId: meera, sharePaise: 1000 })
    db.put('attachments', { transactionId: t.uid, kind: 'RECEIPT', name: 'web.jpg', mime: 'image/jpeg', sizeBytes: 99, fileKey: 'k-web.jpg', addedAt: Date.now() })
    expect(await db.push(store)).toBe(11)
    // The recovery phrase for the phone to join with (read step).
    fs.writeFileSync(path.join(dir, 'words.txt'), (await keyToWords(await LocalDb.exportKey(store, 'cross platform passphrase'))).join(' '))
  })
})
