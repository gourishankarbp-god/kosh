// Reads the local records into the inputs of planning.ts (calendar, runway, shared expenses).
import type { LocalDb, Row } from './db'
import { counted, expenseLines, istDate, moneySummary, nextDue, txns } from './logic'
import { averageDaily, balances, forecast, simplify, type Bill, type Flow } from './planning'

export const today = () => istDate(Date.now())

/** Active recurring payments/incomes and active policy premiums as calendar flows. */
export function planFlows(db: LocalDb, on = today()): (Flow & { kind: string; ref: string; remindDaysBefore: number })[] {
  const out: (Flow & { kind: string; ref: string; remindDaysBefore: number })[] = []
  for (const r of db.rows('recurring_rules')) {
    if (!r.active) continue
    const due = r.nextDueDate || nextDue(r.startDate, r.frequency, on); if (!due) continue
    out.push({ key: 'r' + r.uid, ref: r.uid, kind: r.type === 'INCOME' ? 'INCOME' : 'BILL', name: r.name, amountPaise: r.amountPaise, income: r.type === 'INCOME', start: r.startDate, frequency: r.frequency, nextDue: due, remindDaysBefore: r.remindDaysBefore ?? 3 })
  }
  for (const i of db.rows('investments')) {
    if (i.status !== 'ACTIVE' || !i.installmentPaise) continue
    const due = nextDue(i.startDate, i.frequency, on); if (!due || (i.maturityDate && due > i.maturityDate)) continue
    out.push({ key: 'i' + i.uid, ref: i.uid, kind: i.kind, name: i.name, amountPaise: i.installmentPaise, income: false, start: i.startDate, frequency: i.frequency, nextDue: due, remindDaysBefore: 3 })
  }
  return out
}

/** Everyday spending per day: saved expenses of the last 90 days (or since the first one) that are not a recurring payment. */
export function dailySpend(db: LocalDb, now = Date.now()) {
  const from = now - 90 * 86_400_000
  const list = txns(db).filter(t => counted(t) && t.type === 'EXPENSE' && !t.recurringId && t.dateMillis >= from && t.dateMillis <= now)
  if (!list.length) return 0
  const first = Math.min(...list.map(t => t.dateMillis))
  const days = Math.max(14, Math.min(90, Math.ceil((now - first) / 86_400_000)))
  return averageDaily(expenseLines(db, list).reduce((s, l) => s + l.amountPaise, 0), days)
}

export function runway(db: LocalDb, days = 365) {
  const m = moneySummary(db)
  return forecast(m.bank + m.cash - m.cards, today(), planFlows(db), dailySpend(db), days)
}

// ------------------------------------------------------------ shared expenses
export const people = (db: LocalDb) => db.rows('people').sort((a, b) => (a.archived - b.archived) || a.name.localeCompare(b.name))
export const personName = (db: LocalDb, id: string | null) => id === null || id === '' ? 'You' : db.get('people', id)?.name ?? 'Someone'
export function sharedBills(db: LocalDb): (Row & { shares: Row[] })[] {
  const shares = db.rows('shared_bill_shares')
  return db.rows('shared_bills').map(b => ({ ...b, shares: shares.filter(s => s.billId === b.uid) }) as Row & { shares: Row[] }).sort((a, b) => b.dateMillis - a.dateMillis)
}
export function sharedBalances(db: LocalDb) {
  const bills: Bill[] = sharedBills(db).map(b => ({ paidBy: b.paidById ?? null, totalPaise: b.totalPaise, shares: b.shares.map(s => ({ personId: s.personId ?? null, paise: s.sharePaise })) }))
  const net = balances(bills, db.rows('settlements').map(s => ({ from: s.fromPersonId ?? null, to: s.toPersonId ?? null, paise: s.amountPaise })))
  return { net, plan: simplify(net) }
}
/** Saves a bill with its shares (replacing old shares when editing). */
export function saveSharedBill(db: LocalDb, bill: Record<string, any>, shares: { personId: string | null; sharePaise: number }[], uid?: string) {
  const id = db.put('shared_bills', { ...bill, createdAt: bill.createdAt ?? Date.now() }, uid)
  db.rows('shared_bill_shares').filter(s => s.billId === id).forEach(s => db.remove('shared_bill_shares', s.uid))
  shares.filter(s => s.sharePaise > 0).forEach(s => db.put('shared_bill_shares', { billId: id, personId: s.personId, sharePaise: s.sharePaise }))
  return id
}
export function deleteSharedBill(db: LocalDb, uid: string) {
  db.rows('shared_bill_shares').filter(s => s.billId === uid).forEach(s => db.remove('shared_bill_shares', s.uid))
  db.remove('shared_bills', uid)
}
