// Feeds the web app's local data into the shared analytics (analytics.ts ↔ Android Analytics.kt).
import type { LocalDb, Row } from './db'
import * as A from './analytics'
import { accounts as realAccounts, addMonths, balanceOf, budgetStatus, flows, istDate, nextDue, thisMonth, txns, type Account } from './logic'

export function analyticsTxns(db: LocalDb): A.ATxn[] {
  const splits = new Map<string, A.ASplit[]>()
  for (const s of db.rows('transaction_splits')) { const k = s.transactionId as string; if (!splits.has(k)) splits.set(k, []); splits.get(k)!.push({ categoryId: s.categoryId, amountPaise: s.amountPaise }) }
  return txns(db).map(t => ({
    id: t.uid, type: t.type, status: t.status, direction: t.direction, amountPaise: t.amountPaise, dateMillis: t.dateMillis,
    categoryId: t.categoryId, merchant: t.merchantName, accountId: t.accountId, toAccountId: t.toAccountId, splits: splits.get(t.uid) ?? [],
    recurringId: t.recurringId, sources: t.sources, confidence: t.confidence, linkedTxnId: t.linkedTxnId,
  }))
}
export const analyticsCats = (db: LocalDb): A.ACategory[] => db.rows('categories').map(c => ({ id: c.id ?? c.uid, parentId: c.parentId ?? null, isFixed: !!c.isFixed }))
export const analyticsArchives = (db: LocalDb): A.AArchive[] =>
  db.rows('archive_index').map(a => ({ month: a.month ?? a.uid, income: a.income, expense: a.expense, refunds: a.refunds, invested: a.invested }))
/** All accounts with their balances; Analytics.liquidity leaves out archived ones, loans and debit cards. */
export function analyticsAccounts(db: LocalDb): A.AAccount[] {
  const f = flows(db)
  return db.rows<Account>('accounts').map(a => ({ id: a.uid, kind: a.kind, bank: a.bank, archived: !!a.archived, balancePaise: balanceOf(a, f) }))
}
export const liquidityOf = (db: LocalDb) => A.liquidity(analyticsAccounts(db))
export const visibleAccounts = realAccounts

/** This month's budgets in the shape budgetSummary expects (same rows the Budgets page shows). */
export const analyticsBudgets = (db: LocalDb, ym = thisMonth()): A.ABudget[] =>
  budgetStatus(db, ym).map(b => ({ categoryId: b.categoryId as string, availablePaise: b.available, spentPaise: b.spent }))

// ------------------------------------------------------------------ periods (same presets as the phone)
export const PERIODS = [
  ['THIS_MONTH', 'This month'], ['LAST_MONTH', 'Last month'], ['LAST_3', '3 months'], ['LAST_6', '6 months'], ['LAST_12', '12 months'], ['FY', 'This FY'], ['CUSTOM', 'Custom'],
] as const
export type Period = typeof PERIODS[number][0]
const monthEnd = (ym: string) => A.addDays(addMonths(ym, 1) + '-01', -1)
export function periodRange(p: Period, today = istDate(Date.now()), custom?: A.DateRange | null): A.DateRange {
  const now = today.slice(0, 7)
  switch (p) {
    case 'LAST_MONTH': { const m = addMonths(now, -1); return { start: m + '-01', end: monthEnd(m) } }
    case 'LAST_3': return { start: addMonths(now, -2) + '-01', end: monthEnd(now) }
    case 'LAST_6': return { start: addMonths(now, -5) + '-01', end: monthEnd(now) }
    case 'LAST_12': return { start: addMonths(now, -11) + '-01', end: monthEnd(now) }
    case 'FY': return A.fyRange(today)
    case 'CUSTOM': return custom ?? { start: now + '-01', end: monthEnd(now) }
    default: return { start: now + '-01', end: monthEnd(now) }
  }
}
const fmt = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
export function rangeLabel(r: A.DateRange): string {
  if (r.start.endsWith('-01') && r.end === monthEnd(r.start.slice(0, 7))) return new Date(r.start + 'T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return `${fmt(r.start)} – ${fmt(r.end)}`
}

// ------------------------------------------------------------------ upcoming commitments
export type Due = { key: string; name: string; amountPaise: number; due: string; income: boolean; href: string }
/** Recurring payments and policy premiums/instalments due by today + days (overdue included for recurring rules). */
export function upcoming(db: LocalDb, days = 14, today = istDate(Date.now())): Due[] {
  const limit = A.addDays(today, days); const out: Due[] = []
  for (const r of db.rows('recurring_rules')) {
    if (!r.active) continue
    const due = (r.nextDueDate as string) || nextDue(r.startDate, r.frequency, today)
    if (due && due <= limit) out.push({ key: 'r' + r.uid, name: r.name, amountPaise: r.amountPaise, due, income: r.type === 'INCOME', href: '#/recurring' })
  }
  for (const i of db.rows('investments')) {
    if (i.status !== 'ACTIVE' || !i.installmentPaise || i.frequency === 'ONE_TIME') continue
    const due = nextDue(i.startDate, i.frequency, today)
    if (due && due <= limit && (!i.maturityDate || due <= i.maturityDate)) out.push({ key: 'i' + i.uid, name: i.name, amountPaise: i.installmentPaise, due, income: false, href: '#/policies/' + i.uid })
  }
  // Credit-card bills entered by the owner, until payments into the card since the statement cover them (same rule as the phone).
  const names = new Map(db.rows<Account>('accounts').map(a => [a.uid, a.name]))
  for (const c of cardProfiles(db).values()) {
    if (!c.dueDate || !(c.totalDuePaise > 0) || c.dueDate > limit || c.dueDate < A.addDays(today, -30)) continue
    const since = c.statementDate || A.addDays(c.dueDate, -30)
    const paid = txns(db).filter(t => t.status === 'POSTED' && t.type === 'TRANSFER' && t.toAccountId === c.accountId && istDate(t.dateMillis) >= since).reduce((s, t) => s + t.amountPaise, 0)
    if (paid < c.totalDuePaise) out.push({ key: 'c' + c.accountId, name: `${names.get(c.accountId) ?? 'Card'} bill`, amountPaise: c.totalDuePaise - paid, due: c.dueDate, income: false, href: '#/accounts' })
  }
  return out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.name.localeCompare(b.name)))
}
export function dueLabel(due: string, today = istDate(Date.now())): string {
  const n = A.daysBetweenInclusive(today, due) - 1
  return n < 0 ? `${-n} day${n === -1 ? '' : 's'} overdue` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days · ${fmt(due)}`
}

// ================================================================== 1.3.0 (Room v5 tables, shared with the phone)
/** Preference keys shared with the phone (app/.../data/Profiles.kt Prefs). */
export const PREF = { SMALL_TICKET: 'smallTicketPaise', NIGHT_START: 'nightStart', NIGHT_END: 'nightEnd', ESSENTIAL_MONTHLY: 'essentialMonthlyPaise' }
export function prefs(db: LocalDb): Record<string, string> { const o: Record<string, string> = {}; for (const p of db.rows('user_prefs')) if (p.value) o[p.key ?? p.uid] = p.value; return o }
export const prefNum = (p: Record<string, string>, k: string): number | null => { const v = Number(p[k]); return p[k] && isFinite(v) ? v : null }
export function behaviourOptions(p: Record<string, string>): A.BehaviourOptions {
  const hour = (k: string, d: number) => { const v = prefNum(p, k); return v !== null && v >= 0 && v <= 23 ? v : d }
  return { smallTicketPaise: (prefNum(p, PREF.SMALL_TICKET) ?? 0) > 0 ? prefNum(p, PREF.SMALL_TICKET)! : A.DEFAULT_SMALL_TICKET_PAISE, nightStartHour: hour(PREF.NIGHT_START, A.DEFAULT_NIGHT_START), nightEndHour: hour(PREF.NIGHT_END, A.DEFAULT_NIGHT_END) }
}
export const setPref = (db: LocalDb, key: string, value: string | null) => db.put('user_prefs', { key, value: value ?? '' })
export const spendClassesMap = (db: LocalDb) => new Map(db.rows('category_profiles').map(c => [c.categoryId ?? c.uid, c.spendClass as string]))
export const setSpendClass = (db: LocalDb, categoryId: string, cls: string | null) => cls ? db.put('category_profiles', { categoryId, spendClass: cls }) : db.remove('category_profiles', categoryId)

/** Newest details per card (two devices may each have added a row; the latest edit wins). */
export function cardProfiles(db: LocalDb): Map<string, Row> {
  const m = new Map<string, Row>()
  for (const c of db.rows('card_profiles')) { const cur = m.get(c.accountId); if (!cur || c.updatedAt > cur.updatedAt) m.set(c.accountId, c) }
  return m
}
export function saveCardProfile(db: LocalDb, accountId: string, p: Record<string, unknown>) {
  const cur = cardProfiles(db).get(accountId)
  db.put('card_profiles', { ...p, accountId, updatedAt: Date.now() }, cur?.uid)
}
export function cardInputs(db: LocalDb): { a: Account; c: A.ACard }[] {
  const f = flows(db); const pr = cardProfiles(db)
  return realAccounts(db).filter(a => a.kind === 'CARD').map(a => { const p = pr.get(a.uid)
    return { a, c: { accountId: a.uid, balancePaise: balanceOf(a, f), limitPaise: p?.creditLimitPaise ?? null, statementBalancePaise: p?.statementBalancePaise ?? null,
      totalDuePaise: p?.totalDuePaise ?? null, minDuePaise: p?.minDuePaise ?? null, dueDate: p?.dueDate ?? null } } })
}
export const analyticsRules = (db: LocalDb): A.ARule[] => db.rows('recurring_rules').map(r => ({ id: r.uid, name: r.name, type: r.type, amountPaise: r.amountPaise,
  frequency: r.frequency, active: !!r.active, nextDueDate: r.nextDueDate || null, startDate: r.startDate, merchant: r.merchantKey ?? null }))
/** Recurring rules and active instalment plans as forecast schedules (same as the phone's schedulesFor). */
export function schedules(db: LocalDb, today = istDate(Date.now())): A.ASchedule[] {
  const out: A.ASchedule[] = []
  for (const r of db.rows('recurring_rules')) if (r.active && r.type !== 'TRANSFER') out.push({ label: r.name, amountPaise: r.amountPaise, income: r.type === 'INCOME', frequency: r.frequency, anchor: r.startDate, next: r.nextDueDate || null })
  for (const i of db.rows('investments')) {
    if (i.status !== 'ACTIVE' || !i.installmentPaise || i.frequency === 'ONE_TIME' || A.freqMonths(i.frequency) === 0) continue
    const next = A.nextOccurrence(i.startDate, i.frequency, today); if (!next || (i.maturityDate && next > i.maturityDate)) continue
    out.push({ label: i.name, amountPaise: i.installmentPaise, income: false, frequency: i.frequency, anchor: i.startDate, next })
  }
  return out
}
export function cardDueEvents(db: LocalDb): A.ForecastEvent[] {
  const names = new Map(db.rows<Account>('accounts').map(a => [a.uid, a.name]))
  return [...cardProfiles(db).values()].filter(c => c.dueDate && c.totalDuePaise > 0).map(c => ({ date: c.dueDate, label: `${names.get(c.accountId) ?? 'Card'} bill due`, amountPaise: c.totalDuePaise, income: false }))
}
/** Average monthly income of the last 3 complete months (recurring burden). */
export function avgMonthlyIncome(T: A.ATxn[], today = istDate(Date.now())): number {
  let s = 0
  for (let i = 1; i <= 3; i++) { const m = addMonths(today.slice(0, 7), -i); s += A.summary(T, { start: m + '-01', end: A.addDays(addMonths(m, 1) + '-01', -1) }).income }
  return Math.floor(s / 3)
}
/** Health score with the same inputs as the phone (Home and Insights share it). */
export function health(db: LocalDb, T: A.ATxn[], savingsRate: number | null, volatility: number | null, today = istDate(Date.now())): A.Health {
  const p = prefs(db)
  const ym = today.slice(0, 7)
  const adherence = A.budgetSummary(analyticsBudgets(db), { start: ym + '-01', end: A.addDays(addMonths(ym, 1) + '-01', -1) }, today).adherence
  const util = A.cardsUtilisation(cardInputs(db).map(x => A.cardReport(x.c, [], [], { start: today, end: today }, today))).utilisation
  const burden = A.recurringReport(analyticsRules(db), [], avgMonthlyIncome(T, today)).burden
  const emergency = db.rows('savings_goals').find(g => !g.archived && g.kind === 'EMERGENCY')?.targetPaise ?? null
  return A.healthScore({ savingsRate, adherence, liquidity: liquidityOf(db).available, emergencyTarget: emergency, essentialMonthly: prefNum(p, PREF.ESSENTIAL_MONTHLY), utilisation: util, burden, volatility })
}
