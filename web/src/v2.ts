/**
 * Kosh 2.0 business rules for the web app. Each function has a Kotlin twin with the same name and the same
 * numbers (see engine/Returns.kt, Forecast.kt, Tax.kt, Shared.kt, and data/LoanOps.kt on the phone).
 */
import type { LocalDb, Row } from './db'
import {
  accounts, balanceOf, budgetStatus, categories, counted, expenseLines, flows, fromIstDate, istDate, isLoanAcct,
  nextDue, txns, fyMonths, monthRange, categoryPath, type Account, type BudgetRow, type Txn,
} from './logic'
import { LOAN_CATEGORY, type LoanKind } from './loans'

const DAY = 86_400_000

// ---------------------------------------------------------------- returns (XIRR / CAGR) for LIC, bonds, FD/RD
export type Flow = { dateMillis: number; amountPaise: number } // money out of pocket is negative, money back is positive

/** Annual internal rate of return of dated cash flows (Newton–Raphson, bisection fallback). Null if undefined. */
export function xirr(cf: Flow[]): number | null {
  if (cf.length < 2 || !cf.some(f => f.amountPaise < 0) || !cf.some(f => f.amountPaise > 0)) return null
  const t0 = Math.min(...cf.map(f => f.dateMillis))
  const yrs = cf.map(f => (f.dateMillis - t0) / (365 * DAY))
  const npv = (r: number) => cf.reduce((s, f, i) => s + f.amountPaise / Math.pow(1 + r, yrs[i]), 0)
  const d = (r: number) => cf.reduce((s, f, i) => s - yrs[i] * f.amountPaise / Math.pow(1 + r, yrs[i] + 1), 0)
  let r = 0.08
  for (let i = 0; i < 100; i++) {
    const v = npv(r), dv = d(r)
    if (!isFinite(v) || !isFinite(dv) || dv === 0) break
    const next = r - v / dv
    if (next <= -0.9999 || !isFinite(next)) break
    if (Math.abs(next - r) < 1e-9) return next
    r = next
  }
  let lo = -0.9999, hi = 10
  if (npv(lo) * npv(hi) > 0) return null
  for (let i = 0; i < 300; i++) { const m = (lo + hi) / 2; if (npv(lo) * npv(m) <= 0) hi = m; else lo = m }
  return (lo + hi) / 2
}

/** Compound annual growth from one amount to another over the years between two dates. */
export function cagr(startPaise: number, endPaise: number, fromMillis: number, toMillis: number): number | null {
  const years = (toMillis - fromMillis) / (365 * DAY)
  if (startPaise <= 0 || endPaise <= 0 || years <= 0) return null
  return Math.pow(endPaise / startPaise, 1 / years) - 1
}

/**
 * Expected return of a LIC policy, bond or deposit if held to maturity: what you paid in (entries) against
 * the maturity amount you entered, on the maturity date. Kosh never tracks market values.
 */
export function investmentReturns(db: LocalDb, inv: Row): { paid: number; received: number; xirr: number | null; cagr: number | null; basis: string } | null {
  const entries = db.rows('investment_entries').filter(e => e.investmentId === inv.uid)
  const cf: Flow[] = entries.map(e => ({ dateMillis: e.dateMillis, amountPaise: e.kind === 'CONTRIBUTION' || e.kind === 'OPENING' ? -e.amountPaise : e.amountPaise }))
  const paid = -cf.filter(f => f.amountPaise < 0).reduce((s, f) => s + f.amountPaise, 0)
  let received = cf.filter(f => f.amountPaise > 0).reduce((s, f) => s + f.amountPaise, 0)
  let basis = 'Payments and money received so far'
  if (inv.maturityAmountPaise && inv.maturityDate && inv.status === 'ACTIVE') {
    cf.push({ dateMillis: fromIstDate(inv.maturityDate), amountPaise: inv.maturityAmountPaise }); received += inv.maturityAmountPaise
    basis = 'If held to maturity (your payments so far against the maturity amount you entered)'
  }
  if (!paid) return null
  const first = Math.min(...cf.map(f => f.dateMillis)), last = Math.max(...cf.map(f => f.dateMillis))
  return { paid, received, xirr: xirr(cf), cagr: cagr(paid, received, first, last), basis }
}

// ---------------------------------------------------------------- cash-flow runway (30 / 90 / 365 days)
export type Forecast = { days: number; balance: number }[]
/**
 * Projects your bank + cash balance (cards' dues subtracted) using scheduled recurring payments and income,
 * plus your average daily day-to-day spending over the last 90 days (spending not matched to a recurring payment).
 */
export function runway(db: LocalDb, now = Date.now()): { start: number; dailySpend: number; points: Forecast; zeroInDays: number | null } {
  const f = flows(db); const acc = accounts(db)
  // Bank, wallets and cash add up; a card's balance is negative by what you owe on it.
  const start = acc.reduce((s, a) => s + balanceOf(a, f), 0)
  const since = now - 90 * DAY
  const disc = expenseLines(db, txns(db).filter(t => t.dateMillis >= since && t.dateMillis <= now && !t.recurringId)).reduce((s, l) => s + l.amountPaise, 0)
  const dailySpend = Math.round(disc / 90)
  const today = istDate(now)
  const events: { day: number; delta: number }[] = []
  for (const r of db.rows('recurring_rules').filter(r => r.active)) {
    const sign = r.type === 'INCOME' ? 1 : r.type === 'TRANSFER' ? 0 : -1
    if (!sign) continue
    let d = nextDue(r.startDate, r.frequency, today)
    for (let i = 0; d && i < 400; i++) {
      const day = Math.round((fromIstDate(d) - fromIstDate(today)) / DAY)
      if (day > 365) break
      events.push({ day, delta: sign * r.amountPaise })
      if (r.frequency === 'ONE_TIME') break
      d = nextDue(r.startDate, r.frequency, istDate(fromIstDate(d) + DAY))
    }
  }
  const at = (days: number) => start - dailySpend * days + events.filter(e => e.day <= days && e.day >= 0).reduce((s, e) => s + e.delta, 0)
  let zero: number | null = null
  for (let d = 0; d <= 365; d++) if (at(d) < 0) { zero = d; break }
  return { start, dailySpend, points: [30, 90, 365].map(days => ({ days, balance: at(days) })), zeroInDays: zero }
}

// ---------------------------------------------------------------- tax sections (80C, 80D, …) and the FY export
/** Built-in suggestions; your own choices (category_tax table) override them. Section "" means "not deductible". */
export const DEFAULT_TAX: Record<string, string> = {
  'investments.lic': '80C', 'insurance.life': '80C', 'investments.retirement': '80C', 'education': '80C',
  'insurance.health': '80D', 'health.lab': '80D', 'housing.rent': 'HRA', 'income.interest': '80TTA',
}
export const TAX_SECTIONS = ['80C', '80D', '80E', '80G', '80TTA', '24B', 'HRA']
export function taxSectionOf(db: LocalDb, categoryId: string | null): string | null {
  if (!categoryId) return null
  const own = new Map(db.rows('category_tax').map(r => [r.categoryId as string, r.section as string]))
  for (let c: string | null = categoryId; c; c = categories(db).get(c)?.parentId ?? null) {
    if (own.has(c)) return own.get(c) || null
    if (DEFAULT_TAX[c]) return DEFAULT_TAX[c]
  }
  return null
}
/** Rows for the tax CSV: every counted transaction of the financial year with its tax section (if any). */
export function taxRows(db: LocalDb, fy: number, onlyDeductible: boolean) {
  const months = fyMonths(fy); const [from] = monthRange(months[0]); const [, to] = monthRange(months[11]); const cats = categories(db)
  const rows = txns(db).filter(t => counted(t) && t.dateMillis >= from && t.dateMillis <= to && t.type !== 'TRANSFER')
    .map(t => ({ t, section: taxSectionOf(db, t.categoryId) }))
    .filter(x => !onlyDeductible || x.section)
    .sort((a, b) => a.t.dateMillis - b.t.dateMillis)
  const head = ['Date', 'Type', 'Category', 'Payee / payer', 'Amount (₹)', 'Tax section', 'Note']
  const body = rows.map(({ t, section }) => [istDate(t.dateMillis), t.type, categoryPath(t.categoryId, cats), t.merchantName ?? '', (t.amountPaise / 100).toFixed(2), section ?? '', t.note ?? ''])
  const bySection = new Map<string, number>()
  rows.forEach(({ t, section }) => { if (section && t.type !== 'INCOME') bySection.set(section, (bySection.get(section) ?? 0) + t.amountPaise) })
  return { head, body, bySection: [...bySection.entries()].sort() }
}

// ---------------------------------------------------------------- shared bills ("who owes whom")
export const ME = 'You'
export const membersOf = (g: Row) => String(g.members).split('|').map(s => s.trim()).filter(Boolean)
export function equalShares(members: string[], amountPaise: number): Record<string, number> {
  const base = Math.floor(amountPaise / members.length); let rest = amountPaise - base * members.length
  return Object.fromEntries(members.map(m => [m, base + (rest-- > 0 ? 1 : 0)]))
}
/** Net per member: positive = is owed money, negative = owes. Sums to zero. */
export function groupBalances(entries: Row[], members: string[]): Map<string, number> {
  const net = new Map(members.map(m => [m, 0]))
  const add = (m: string, v: number) => net.set(m, (net.get(m) ?? 0) + v)
  for (const e of entries) {
    if (e.isSettlement) { add(e.paidBy, e.amountPaise); add(e.settleTo, -e.amountPaise); continue }
    add(e.paidBy, e.amountPaise)
    for (const [m, p] of Object.entries<number>(JSON.parse(e.shares || '{}'))) add(m, -p)
  }
  return net
}
/** Fewest payments that settle everyone (greedy: biggest debtor pays biggest creditor). */
export function settlePlan(net: Map<string, number>): { from: string; to: string; amountPaise: number }[] {
  const debt = [...net].filter(([, v]) => v < 0).map(([m, v]) => ({ m, v: -v })).sort((a, b) => b.v - a.v)
  const cred = [...net].filter(([, v]) => v > 0).map(([m, v]) => ({ m, v })).sort((a, b) => b.v - a.v)
  const out: { from: string; to: string; amountPaise: number }[] = []
  let i = 0, j = 0
  while (i < debt.length && j < cred.length) {
    const x = Math.min(debt[i].v, cred[j].v)
    if (x > 0) out.push({ from: debt[i].m, to: cred[j].m, amountPaise: x })
    debt[i].v -= x; cred[j].v -= x
    if (!debt[i].v) i++; if (!cred[j].v) j++
  }
  return out
}

// ---------------------------------------------------------------- budgets for subcategories
export type BudgetNode = BudgetRow & { subs: BudgetRow[]; allocated: number; rest: number }
/**
 * Budgets grouped under their main category. A subcategory budget counts its own spending; the main budget
 * still counts everything under it. "rest" = main limit minus the sub-budgets (what is not given to a subcategory).
 */
export function budgetTree(db: LocalDb, ym: string): { tops: BudgetNode[]; orphans: BudgetRow[] } {
  const rows = budgetStatus(db, ym); const cats = categories(db)
  const byCat = new Map(rows.map(r => [r.categoryId as string, r]))
  const tops: BudgetNode[] = []; const orphans: BudgetRow[] = []
  for (const r of rows) {
    const parent = cats.get(r.categoryId)?.parentId
    if (parent && byCat.has(parent)) continue
    if (parent) { orphans.push(r); continue }
    const subs = rows.filter(s => cats.get(s.categoryId)?.parentId === r.categoryId)
    const allocated = subs.reduce((s, x) => s + x.available, 0)
    tops.push({ ...r, subs, allocated, rest: r.available - allocated })
  }
  return { tops, orphans }
}

// ---------------------------------------------------------------- linking any transaction to a loan
/** Turns an existing transaction (e.g. a UPI payment captured from SMS) into a movement on a loan. */
export function linkToLoan(db: LocalDb, txnUid: string, loanUid: string): void {
  const t = db.get<Txn>('transactions', txnUid); const loan = db.get<Account>('accounts', loanUid)
  if (!t || !loan) throw new Error('Not found')
  const outOfMine = t.direction === 'DEBIT'
  const before = JSON.stringify(t)
  // Money leaving my account goes into the loan account (lent, or paying back what I borrowed); money arriving comes from it.
  const mine = t.accountId && !isLoanAcct(db.get<Account>('accounts', t.accountId) ?? ({} as Account)) ? t.accountId : null
  if (!mine) throw new Error('This transaction has no account of yours to link from.')
  const after = {
    type: 'TRANSFER', direction: 'DEBIT', categoryId: LOAN_CATEGORY,
    accountId: outOfMine ? mine : loanUid, toAccountId: outOfMine ? loanUid : mine,
    updatedAt: Date.now(),
  }
  db.put('transactions', after, txnUid)
  db.put('audit_log', { transactionId: txnUid, at: Date.now(), action: 'LINKED_LOAN', before, after: JSON.stringify({ ...t, ...after }) })
}
/** Undoes linkToLoan using the audit log entry it wrote. */
export function unlinkLoan(db: LocalDb, txnUid: string): boolean {
  const a = db.rows('audit_log').filter(r => r.transactionId === txnUid && r.action === 'LINKED_LOAN').sort((x, y) => y.at - x.at)[0]
  if (!a?.before) return false
  let prev: any; try { prev = JSON.parse(a.before) } catch { return false }
  // A link made on the phone stores phone ids; it can only be undone there.
  if (prev.accountId && !db.get('accounts', String(prev.accountId))) return false
  db.put('transactions', { type: prev.type, direction: prev.direction, categoryId: prev.categoryId, accountId: prev.accountId, toAccountId: prev.toAccountId ?? null, note: prev.note ?? null, updatedAt: Date.now() }, txnUid)
  db.put('audit_log', { transactionId: txnUid, at: Date.now(), action: 'UNLINKED_LOAN', before: null, after: null })
  return true
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')
/** An open loan whose person's name appears in this transaction's payee, for the "Repayment to Ravi?" prompt. */
export function suggestLoan(db: LocalDb, t: Txn): Account | undefined {
  if (t.type === 'TRANSFER' || !t.merchantName || !t.accountId) return undefined
  const name = norm(t.merchantName)
  return db.rows<Account>('accounts').filter(a => isLoanAcct(a) && !a.archived).find(a => {
    const p = norm(a.name.replace(/^(Lent|Borrowed) · /, '')); return p.length >= 3 && (name.includes(p) || p.includes(name) && name.length >= 3)
  })
}
/** Loan due date: a one-time recurring rule pointing at the loan account (the phone already reminds about those). */
export const loanDueRule = (db: LocalDb, loanUid: string) => db.rows('recurring_rules').find(r => r.accountId === loanUid && r.frequency === 'ONE_TIME')
export function setLoanDue(db: LocalDb, loanUid: string, kind: LoanKind, person: string, due: string | null, amountPaise: number) {
  const r = loanDueRule(db, loanUid)
  if (!due) { if (r) db.remove('recurring_rules', r.uid); return }
  db.put('recurring_rules', {
    name: kind === 'BORROWED' ? `Pay back ${person}` : `${person} to pay back`, type: 'TRANSFER', amountPaise: Math.max(1, amountPaise),
    categoryId: LOAN_CATEGORY, merchantKey: null, accountId: loanUid, frequency: 'ONE_TIME', startDate: due, nextDueDate: due, lastPaidDate: null, remindDaysBefore: 3, active: 1,
  }, r?.uid)
}

// ---------------------------------------------------------------- bills calendar
export type CalendarItem = { date: string; name: string; amountPaise: number; kind: 'bill' | 'income' | 'loan' | 'policy' }
/** Everything due in a month: recurring bills/EMIs/income, loan due dates and LIC/bond/RD instalments. */
export function monthCalendar(db: LocalDb, ym: string): CalendarItem[] {
  const first = ym + '-01'; const last = istDate(monthRange(ym)[1])
  const out: CalendarItem[] = []
  for (const r of db.rows('recurring_rules').filter(r => r.active)) {
    let d = nextDue(r.startDate, r.frequency, first)
    for (let i = 0; d && d <= last && i < 31; i++) {
      out.push({ date: d, name: r.name, amountPaise: r.amountPaise, kind: r.categoryId === LOAN_CATEGORY ? 'loan' : r.type === 'INCOME' ? 'income' : 'bill' })
      if (r.frequency === 'ONE_TIME') break
      d = nextDue(r.startDate, r.frequency, istDate(fromIstDate(d) + DAY))
    }
  }
  for (const i of db.rows('investments').filter(i => i.status === 'ACTIVE' && i.installmentPaise)) {
    const d = nextDue(i.startDate, i.frequency, first)
    if (d && d <= last) out.push({ date: d, name: i.name, amountPaise: i.installmentPaise, kind: 'policy' })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name))
}
