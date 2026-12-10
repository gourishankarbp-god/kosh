// Kosh 2.0 analytics — deterministic financial metrics.
// This file is mirrored line for line by app/src/main/java/com/prash/kosh/engine/Analytics.kt.
// Both are checked against the same fixture (parity/dataset.json → parity/expected.json), so a change here
// must be made there too. Rules (spec §8.1): only POSTED counts; transfers are never income or spending;
// money is integer paise; dates are Asia/Kolkata calendar days.

export type ASplit = { categoryId: string; amountPaise: number }
export type ATxn = {
  id: string; type: string; status: string; direction: string; amountPaise: number; dateMillis: number
  categoryId: string | null; merchant: string | null; accountId: string | null; toAccountId: string | null; splits: ASplit[]
  // Optional (1.3.0): used by recurring, forecast and data-quality metrics; absent = unknown.
  recurringId?: string | null; sources?: string; confidence?: number; linkedTxnId?: string | null
}
export type ACategory = { id: string; parentId: string | null; isFixed: boolean }
export type AAccount = { id: string; kind: string; bank: string | null; archived: boolean; balancePaise: number }
export type ABudget = { categoryId: string; availablePaise: number; spentPaise: number }
export type AArchive = { month: string; income: number; expense: number; refunds: number; invested: number }
/** Inclusive range of IST calendar dates, 'yyyy-mm-dd'. */
export type DateRange = { start: string; end: string }

const IST_MS = 330 * 60_000
const DAY_MS = 86_400_000

// ------------------------------------------------------------------ integer helpers (round half away from zero)
/** a ÷ b rounded half away from zero, exactly, for whole numbers. */
export function divRound(a: number, b: number): number {
  if (b === 0) throw new Error('divide by zero')
  const neg = (a < 0) !== (b < 0)
  const q = Math.floor((2 * Math.abs(a) + Math.abs(b)) / (2 * Math.abs(b)))
  return neg ? -q : q
}
/** Whole percent of part in whole; null when whole is zero or less. */
export function percent(part: number, whole: number): number | null {
  return whole <= 0 ? null : divRound(part * 100, whole)
}
/** Change from prev to cur in whole percent; null when prev is zero (no comparison possible). */
export function changePercent(cur: number, prev: number): number | null {
  return prev <= 0 ? null : divRound((cur - prev) * 100, prev)
}

// ------------------------------------------------------------------ dates (IST)
export const istDay = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10)
export const istHour = (ms: number) => new Date(ms + IST_MS).getUTCHours()
/** 0 = Sunday … 6 = Saturday. */
export const istWeekday = (ms: number) => new Date(ms + IST_MS).getUTCDay()
const dayNum = (d: string) => Date.parse(d + 'T00:00:00Z') / DAY_MS
const fromDayNum = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10)
export const addDays = (d: string, n: number) => fromDayNum(dayNum(d) + n)
export const daysBetweenInclusive = (a: string, b: string) => dayNum(b) - dayNum(a) + 1
const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
export const inRange = (ms: number, r: DateRange) => { const d = istDay(ms); return d >= r.start && d <= r.end }

/** Days of the range that have happened by `today` (inclusive); 0 before it starts. */
export function elapsedDays(r: DateRange, today: string): number {
  if (today < r.start) return 0
  return daysBetweenInclusive(r.start, today < r.end ? today : r.end)
}
/** Days left in the range counting today; 0 once it has ended. */
export function remainingDays(r: DateRange, today: string): number {
  if (today > r.end) return 0
  return daysBetweenInclusive(today < r.start ? r.start : today, r.end)
}

/**
 * The period to compare with. A range starting on the 1st compares with the same days of the previous month
 * (1–20 Nov ↔ 1–20 Oct, a whole month ↔ the whole previous month); any other range compares with the same number
 * of days just before it. Equal-length windows avoid comparing part of a month with a whole one.
 */
export function comparablePrevious(r: DateRange): DateRange {
  const [y, m, d] = r.start.split('-').map(Number)
  if (d === 1) {
    const [ey, em, ed] = r.end.split('-').map(Number)
    const months = (ey - y) * 12 + (em - m) // 0 for a range inside one month
    // Shift back by the number of months the range touches; the last month keeps the same day (clamped),
    // or its full length when the range ends on a month end.
    const startIdx = y * 12 + (m - 1) - (months + 1)
    const start = `${Math.floor(startIdx / 12)}-${String(startIdx % 12 + 1).padStart(2, '0')}-01`
    const endMonthIdx = startIdx + months
    const eyp = Math.floor(endMonthIdx / 12); const emp = endMonthIdx % 12 + 1
    const fullEnd = ed === lastDayOfMonth(ey, em)
    const day = fullEnd ? lastDayOfMonth(eyp, emp) : Math.min(ed, lastDayOfMonth(eyp, emp))
    return { start, end: `${eyp}-${String(emp).padStart(2, '0')}-${String(day).padStart(2, '0')}` }
  }
  const len = daysBetweenInclusive(r.start, r.end)
  return { start: addDays(r.start, -len), end: addDays(r.start, -1) }
}

/** Indian financial year (April–March) containing `day`. */
export function fyRange(day: string): DateRange {
  const [y, m] = day.split('-').map(Number); const s = m >= 4 ? y : y - 1
  return { start: `${s}-04-01`, end: `${s + 1}-03-31` }
}

// ------------------------------------------------------------------ accounts
// Loans and debit cards are WALLET accounts tagged in `bank` (see web/src/logic.ts). They hold no spendable money.
export const isLoanAccount = (kind: string, bank: string | null) => kind === 'WALLET' && (bank === 'Lent' || bank === 'Borrowed')
export const isDebitCard = (kind: string, bank: string | null) => kind === 'WALLET' && !!bank && bank.startsWith('debit:')

export type Liquidity = { bank: number; cash: number; wallet: number; available: number; cardOutstanding: number }
/** Available liquidity = bank + cash + wallets. Card balances are shown separately and never added; credit limits are not money. */
export function liquidity(accounts: AAccount[]): Liquidity {
  let bank = 0, cash = 0, wallet = 0, card = 0
  for (const a of accounts) {
    if (a.archived || isLoanAccount(a.kind, a.bank) || isDebitCard(a.kind, a.bank)) continue
    if (a.kind === 'BANK') bank += a.balancePaise
    else if (a.kind === 'CASH') cash += a.balancePaise
    else if (a.kind === 'WALLET') wallet += a.balancePaise
    else if (a.kind === 'CARD') card += -a.balancePaise
  }
  return { bank, cash, wallet, available: bank + cash + wallet, cardOutstanding: card }
}

// ------------------------------------------------------------------ period summary (§3.1)
export type Summary = {
  income: number; grossExpense: number; refunds: number; netExpense: number; invested: number; transfers: number
  netSavings: number; savingsRate: number | null; count: number; archivedMonths: number
}
/**
 * Totals for a period. Net expense = gross expense − refunds (never below zero). Net savings = income − net expense;
 * investments and premiums are reported separately, not as spending. Months moved to the Drive archive contribute
 * their stored totals (`archives` whose month lies inside the range).
 */
export function summary(txns: ATxn[], r: DateRange, archives: AArchive[] = []): Summary {
  let income = 0, gross = 0, refunds = 0, invested = 0, transfers = 0, count = 0
  for (const t of txns) {
    if (t.status !== 'POSTED' || !inRange(t.dateMillis, r)) continue
    count++
    if (t.type === 'INCOME') income += t.amountPaise
    else if (t.type === 'EXPENSE') gross += t.amountPaise
    else if (t.type === 'REFUND') refunds += t.amountPaise
    else if (t.type === 'INVESTMENT') invested += t.amountPaise
    else if (t.type === 'TRANSFER') transfers += t.amountPaise
  }
  let archivedMonths = 0
  for (const a of archives) {
    if (a.month + '-01' < r.start || a.month + '-01' > r.end) continue
    archivedMonths++; income += a.income; gross += a.expense; refunds += a.refunds; invested += a.invested
  }
  const net = Math.max(0, gross - refunds)
  const rate = income <= 0 ? null : divRound((income - net) * 100, income)
  return { income, grossExpense: gross, refunds, netExpense: net, invested, transfers, netSavings: income - net, savingsRate: rate, count, archivedMonths }
}

// ------------------------------------------------------------------ expense lines and categories
export type Line = { categoryId: string; amountPaise: number; t: ATxn }
/** POSTED expense lines in the range: split transactions contribute their parts. */
export function expenseLines(txns: ATxn[], r: DateRange): Line[] {
  const out: Line[] = []
  for (const t of txns) {
    if (t.status !== 'POSTED' || t.type !== 'EXPENSE' || !inRange(t.dateMillis, r)) continue
    if (t.splits.length) for (const s of t.splits) out.push({ categoryId: s.categoryId, amountPaise: s.amountPaise, t })
    else out.push({ categoryId: t.categoryId ?? 'other', amountPaise: t.amountPaise, t })
  }
  return out
}
export function topCategoryOf(id: string, cats: Map<string, ACategory>): string {
  return cats.get(id)?.parentId ?? (id.includes('.') ? id.slice(0, id.indexOf('.')) : id)
}
function isFixedCategory(id: string, cats: Map<string, ACategory>): boolean {
  const c = cats.get(id); if (!c) return false
  return c.isFixed || (!!c.parentId && !!cats.get(c.parentId)?.isFixed)
}
/** Spending by top-level category, largest first (ties by id). Gross, before refunds. */
export function byTopCategory(txns: ATxn[], cats: ACategory[], r: DateRange): [string, number][] {
  const byId = new Map(cats.map(c => [c.id, c])); const m = new Map<string, number>()
  for (const l of expenseLines(txns, r)) { const k = topCategoryOf(l.categoryId, byId); m.set(k, (m.get(k) ?? 0) + l.amountPaise) }
  return sortDesc([...m.entries()])
}
const sortDesc = (e: [string, number][]) => e.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

// ------------------------------------------------------------------ spending behaviour (§3.2)
export type Bucket = { total: number; count: number }
export type Behaviour = {
  days: number; dailyAverage: number; weeklyAverage: number
  weekday: Bucket; weekend: Bucket; night: Bucket
  bands: { morning: number; afternoon: number; evening: number; night: number }
  smallTicket: Bucket; count: number; averageValue: number | null; medianValue: number | null
  largest: { amountPaise: number; merchant: string | null; id: string } | null
  topMerchants: [string, number][]; merchantConcentration: number | null
  topCategories: [string, number][]; categoryConcentration: number | null
  refundRatio: number | null; volatility: number | null; fixed: number; variable: number
}
export type BehaviourOptions = { smallTicketPaise?: number; nightStartHour?: number; nightEndHour?: number }
export const DEFAULT_SMALL_TICKET_PAISE = 20_000 // ₹200
export const DEFAULT_NIGHT_START = 22, DEFAULT_NIGHT_END = 5

/**
 * Behaviour metrics over the days that have happened in `r`.
 *  - Daily average = net expense ÷ calendar days elapsed; weekly = daily × 7.
 *  - Weekday/weekend, time bands, night, small-ticket, count, median and largest use whole expense transactions (gross).
 *  - Average transaction value = net expense ÷ number of expense transactions.
 *  - Concentration = share of gross expense taken by the top 3 merchants / top-level categories.
 *  - Refund ratio = refunds ÷ gross expense. Volatility = coefficient of variation of daily gross spend (needs 2+ days).
 *  - Fixed/variable split uses categories marked fixed (or whose parent is), on expense lines.
 * Time bands: morning 05–12, afternoon 12–17, evening 17–22, night 22–05 (IST).
 */
export function behaviour(txns: ATxn[], cats: ACategory[], r: DateRange, today: string, o: BehaviourOptions = {}): Behaviour {
  const small = o.smallTicketPaise ?? DEFAULT_SMALL_TICKET_PAISE
  const ns = o.nightStartHour ?? DEFAULT_NIGHT_START, ne = o.nightEndHour ?? DEFAULT_NIGHT_END
  const byId = new Map(cats.map(c => [c.id, c]))
  const s = summary(txns, r)
  const exp = txns.filter(t => t.status === 'POSTED' && t.type === 'EXPENSE' && inRange(t.dateMillis, r))
    .sort((a, b) => a.dateMillis - b.dateMillis || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const days = elapsedDays(r, today)
  const weekday: Bucket = { total: 0, count: 0 }, weekend: Bucket = { total: 0, count: 0 }, night: Bucket = { total: 0, count: 0 }, smallB: Bucket = { total: 0, count: 0 }
  const bands = { morning: 0, afternoon: 0, evening: 0, night: 0 }
  const merchants = new Map<string, number>()
  const perDay = new Map<string, number>()
  let largest: Behaviour['largest'] = null
  for (const t of exp) {
    const wd = istWeekday(t.dateMillis); const h = istHour(t.dateMillis)
    const b = wd === 0 || wd === 6 ? weekend : weekday; b.total += t.amountPaise; b.count++
    if (h >= 5 && h < 12) bands.morning += t.amountPaise
    else if (h >= 12 && h < 17) bands.afternoon += t.amountPaise
    else if (h >= 17 && h < 22) bands.evening += t.amountPaise
    else bands.night += t.amountPaise
    const inNight = ns > ne ? (h >= ns || h < ne) : (h >= ns && h < ne)
    if (inNight) { night.total += t.amountPaise; night.count++ }
    if (t.amountPaise < small) { smallB.total += t.amountPaise; smallB.count++ }
    const mk = t.merchant ?? 'Unknown'; merchants.set(mk, (merchants.get(mk) ?? 0) + t.amountPaise)
    const d = istDay(t.dateMillis); perDay.set(d, (perDay.get(d) ?? 0) + t.amountPaise)
    if (!largest || t.amountPaise > largest.amountPaise) largest = { amountPaise: t.amountPaise, merchant: t.merchant, id: t.id }
  }
  const values = exp.map(t => t.amountPaise).sort((a, b) => a - b)
  const n = values.length
  const median = n === 0 ? null : n % 2 ? values[(n - 1) / 2] : divRound(values[n / 2 - 1] + values[n / 2], 2)
  const topM = sortDesc([...merchants.entries()]).slice(0, 3)
  const topC = byTopCategory(txns, cats, r).slice(0, 3)
  let fixed = 0, variable = 0
  for (const l of expenseLines(txns, r)) { if (isFixedCategory(l.categoryId, byId)) fixed += l.amountPaise; else variable += l.amountPaise }
  // Volatility over elapsed days, including days with no spending.
  let volatility: number | null = null
  if (days >= 2 && s.grossExpense > 0) {
    const series: number[] = []
    const start = r.start
    for (let i = 0; i < days; i++) series.push(perDay.get(addDays(start, i)) ?? 0)
    const mean = series.reduce((a, v) => a + v, 0) / days
    const variance = series.reduce((a, v) => a + (v - mean) * (v - mean), 0) / days
    volatility = mean > 0 ? Math.round(Math.sqrt(variance) / mean * 100) : null
  }
  return {
    days, dailyAverage: days > 0 ? divRound(s.netExpense, days) : 0, weeklyAverage: days > 0 ? divRound(s.netExpense * 7, days) : 0,
    weekday, weekend, night, bands, smallTicket: smallB, count: n,
    averageValue: n > 0 ? divRound(s.netExpense, n) : null, medianValue: median, largest,
    topMerchants: topM, merchantConcentration: percent(topM.reduce((a, e) => a + e[1], 0), s.grossExpense),
    topCategories: topC, categoryConcentration: percent(topC.reduce((a, e) => a + e[1], 0), s.grossExpense),
    refundRatio: percent(s.refunds, s.grossExpense), volatility, fixed, variable,
  }
}

/** Gross spending per elapsed day of the range (for trend bars), oldest first. */
export function dailySpend(txns: ATxn[], r: DateRange, today: string): [string, number][] {
  const days = elapsedDays(r, today); const m = new Map<string, number>()
  for (const t of txns) if (t.status === 'POSTED' && t.type === 'EXPENSE' && inRange(t.dateMillis, r)) { const d = istDay(t.dateMillis); m.set(d, (m.get(d) ?? 0) + t.amountPaise) }
  return Array.from({ length: days }, (_, i) => { const d = addDays(r.start, i); return [d, m.get(d) ?? 0] as [string, number] })
}

// ------------------------------------------------------------------ budgets (§3.3)
export type BudgetSummary = {
  available: number; spent: number; remaining: number; utilisation: number | null
  daysLeft: number; safeDaily: number | null; projected: number | null; overrunLikely: boolean
  approaching: string[]; over: string[]; adherence: number | null
}
/**
 * Budget position for one budget month (`month` = the month's full date range). Rows come from each client's
 * existing budget logic (limits, rollover), so this only aggregates.
 *  - Safe daily spending = remaining ÷ days left counting today; null once the month is over; 0 when nothing is left.
 *  - Projected month-end spend = spent so far at the current daily pace × days in the month (an estimate, not actual).
 *  - Approaching = 80–99% used; over = 100%+. Adherence = share of budgets within their limit.
 */
export function budgetSummary(rows: ABudget[], month: DateRange, today: string, approachingAt = 80): BudgetSummary {
  const available = rows.reduce((a, b) => a + b.availablePaise, 0)
  const spent = rows.reduce((a, b) => a + b.spentPaise, 0)
  const remaining = available - spent
  const total = daysBetweenInclusive(month.start, month.end)
  const elapsed = elapsedDays(month, today)
  const daysLeft = remainingDays(month, today)
  const projected = elapsed === 0 ? null : elapsed >= total ? spent : divRound(spent * total, elapsed)
  const pct = (b: ABudget) => percent(b.spentPaise, b.availablePaise) ?? 0
  const sorted = [...rows].sort((a, b) => (a.categoryId < b.categoryId ? -1 : a.categoryId > b.categoryId ? 1 : 0))
  return {
    available, spent, remaining, utilisation: percent(spent, available), daysLeft,
    safeDaily: daysLeft === 0 ? null : remaining <= 0 ? 0 : Math.floor(remaining / daysLeft),
    projected, overrunLikely: projected !== null && available > 0 && projected > available,
    approaching: sorted.filter(b => pct(b) >= approachingAt && pct(b) < 100).map(b => b.categoryId),
    over: sorted.filter(b => pct(b) >= 100).map(b => b.categoryId),
    adherence: rows.length ? divRound(rows.filter(b => b.spentPaise <= b.availablePaise).length * 100, rows.length) : null,
  }
}

// ------------------------------------------------------------------ local findings for the Home insight card
export type Finding =
  | { kind: 'CATEGORY_UP'; categoryId: string; cur: number; prev: number; pct: number }
  | { kind: 'SAVINGS_RATE'; cur: number; prev: number }
  | { kind: 'SMALL_TICKET_UP'; cur: number; prev: number; pct: number }
/**
 * Up to two evidence-backed findings comparing a period with its comparable previous period:
 * the category with the largest rise (≥ 20% and ≥ ₹500), a savings-rate change of 5+ points,
 * and small-ticket spending up 20%+ (≥ ₹300). Nothing is reported without data in both periods.
 */
export function findings(txns: ATxn[], cats: ACategory[], r: DateRange, today: string, o: BehaviourOptions = {}): Finding[] {
  // Compare only the days that have happened: a current month is cut at today, and so is its comparison window.
  const cutR: DateRange = { start: r.start, end: today < r.end ? today : r.end }
  const cutPrev = comparablePrevious(cutR)
  const out: Finding[] = []
  const cur = new Map(byTopCategory(txns, cats, cutR)); const prev = new Map(byTopCategory(txns, cats, cutPrev))
  let best: Finding | null = null
  for (const [k, v] of [...cur.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const p = prev.get(k) ?? 0; if (p <= 0) continue
    const pct = changePercent(v, p)!
    if (pct >= 20 && v - p >= 50_000 && (!best || (best.kind === 'CATEGORY_UP' && v - p > best.cur - best.prev))) best = { kind: 'CATEGORY_UP', categoryId: k, cur: v, prev: p, pct }
  }
  if (best) out.push(best)
  const sc = summary(txns, cutR), sp = summary(txns, cutPrev)
  if (sc.savingsRate !== null && sp.savingsRate !== null && Math.abs(sc.savingsRate - sp.savingsRate) >= 5) out.push({ kind: 'SAVINGS_RATE', cur: sc.savingsRate, prev: sp.savingsRate })
  const bc = behaviour(txns, cats, cutR, today, o).smallTicket.total, bp = behaviour(txns, cats, cutPrev, cutPrev.end, o).smallTicket.total
  if (bp > 0) { const pct = changePercent(bc, bp)!; if (pct >= 20 && bc - bp >= 30_000) out.push({ kind: 'SMALL_TICKET_UP', cur: bc, prev: bp, pct }) }
  return out.slice(0, 2)
}

// ================================================================== Kosh 2.0 release 2 (1.3.0)

/** Months per repeat for a frequency name (ONE_TIME / unknown = 0, not recurring). */
export function freqMonths(f: string): number { return ({ MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, YEARLY: 12 } as Record<string, number>)[f] ?? 0 }
/** d + n months, keeping the day where possible (31 Jan + 1 month = 28/29 Feb). */
export function addMonthsKeep(d: string, n: number): string {
  const [y, m, day] = d.split('-').map(Number)
  const idx = y * 12 + (m - 1) + n; const ny = Math.floor(idx / 12), nm = idx % 12 + 1
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(day, lastDayOfMonth(ny, nm))).padStart(2, '0')}`
}
/** First occurrence of a schedule on or after `from`, stepping from `anchor` (occurrence n = anchor + n×step months). */
export function nextOccurrence(anchor: string, frequency: string, from: string): string | null {
  const step = freqMonths(frequency)
  if (step === 0) return anchor >= from ? anchor : null
  let n = 0, d = anchor
  while (d < from && n < 2400) { n++; d = addMonthsKeep(anchor, n * step) }
  return d
}

// ------------------------------------------------------------------ credit cards (§3.5)
export type ACard = {
  accountId: string; balancePaise: number; limitPaise: number | null
  statementBalancePaise: number | null; totalDuePaise: number | null; minDuePaise: number | null; dueDate: string | null
}
export type CardReport = {
  accountId: string; outstanding: number; limit: number | null; available: number | null; utilisation: number | null
  spend: number; payments: number; refunds: number; fees: number; interest: number
  statementBalance: number | null; totalDue: number | null; minDue: number | null; dueDate: string | null; daysToDue: number | null; dueSoon: boolean
  topCategories: [string, number][]
}
export const FEE_CATEGORY = 'charges.fees', INTEREST_CATEGORY = 'charges.interest'
/**
 * One card over a period. Outstanding = what the transactions say is owed now (−balance). Limit, statement balance,
 * total due, minimum due and due date are only what the owner entered — never inferred, never substituted for one another.
 * Utilisation = outstanding ÷ limit (null without a limit). Spend = posted card expenses; bill payments are transfers into
 * the card and are counted as payments, not spending. Due soon = due within 7 days.
 */
export function cardReport(card: ACard, txns: ATxn[], cats: ACategory[], r: DateRange, today: string): CardReport {
  const byId = new Map(cats.map(c => [c.id, c]))
  let spend = 0, payments = 0, refunds = 0, fees = 0, interest = 0; const catTotals = new Map<string, number>()
  for (const t of txns) {
    if (t.status !== 'POSTED' || !inRange(t.dateMillis, r)) continue
    if (t.type === 'EXPENSE' && t.accountId === card.accountId) {
      spend += t.amountPaise
      const lines = t.splits.length ? t.splits : [{ categoryId: t.categoryId ?? 'other', amountPaise: t.amountPaise }]
      for (const l of lines) {
        if (l.categoryId === FEE_CATEGORY) fees += l.amountPaise
        if (l.categoryId === INTEREST_CATEGORY) interest += l.amountPaise
        const k = topCategoryOf(l.categoryId, byId); catTotals.set(k, (catTotals.get(k) ?? 0) + l.amountPaise)
      }
    } else if (t.type === 'TRANSFER' && t.toAccountId === card.accountId) payments += t.amountPaise
    else if (t.type === 'REFUND' && t.accountId === card.accountId) refunds += t.amountPaise
  }
  const outstanding = -card.balancePaise
  const limit = card.limitPaise && card.limitPaise > 0 ? card.limitPaise : null
  const daysToDue = card.dueDate ? daysBetweenInclusive(today, card.dueDate) - 1 : null
  return {
    accountId: card.accountId, outstanding, limit, available: limit === null ? null : limit - outstanding,
    utilisation: limit === null ? null : percent(Math.max(0, outstanding), limit),
    spend, payments, refunds, fees, interest,
    statementBalance: card.statementBalancePaise, totalDue: card.totalDuePaise, minDue: card.minDuePaise, dueDate: card.dueDate,
    daysToDue, dueSoon: daysToDue !== null && daysToDue >= 0 && daysToDue <= 7, topCategories: sortDesc([...catTotals.entries()]).slice(0, 3),
  }
}
/** Utilisation across cards whose limit is known; cards without a limit are counted, not guessed. */
export function cardsUtilisation(reports: CardReport[]): { utilisation: number | null; withLimit: number; withoutLimit: number; outstanding: number; limit: number } {
  const known = reports.filter(c => c.limit !== null)
  const out = known.reduce((a, c) => a + Math.max(0, c.outstanding), 0), lim = known.reduce((a, c) => a + (c.limit ?? 0), 0)
  return { utilisation: percent(out, lim), withLimit: known.length, withoutLimit: reports.length - known.length, outstanding: out, limit: lim }
}

// ------------------------------------------------------------------ recurring & subscriptions (§3.6)
export type ARule = { id: string; name: string; type: string; amountPaise: number; frequency: string; active: boolean; nextDueDate: string | null; startDate: string; merchant: string | null }
export type RecurringReport = {
  activeCount: number; monthlyExpense: number; annualExpense: number; monthlyIncome: number; burden: number | null
  changes: { ruleId: string; expected: number; last: number; pct: number }[]
}
/**
 * Monthly equivalent = amount ÷ months between payments (quarterly ₹3,000 = ₹1,000 a month); annual = monthly × 12,
 * both rounded half away from zero. Burden = recurring expenses a month ÷ average monthly income (§3.6), null without income.
 * Amount changes: the latest posted payment linked to a rule differs from the rule's amount by 1% or more.
 */
export function recurringReport(rules: ARule[], txns: ATxn[], avgMonthlyIncome: number): RecurringReport {
  let monthly = 0, monthlyInc = 0, annualExp = 0, count = 0
  const changes: RecurringReport['changes'] = []
  for (const r of [...rules].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const step = freqMonths(r.frequency); if (!r.active || step === 0) continue
    count++
    if (r.type === 'INCOME') { monthlyInc += divRound(r.amountPaise, step); continue }
    if (r.type !== 'EXPENSE' && r.type !== 'INVESTMENT') continue
    monthly += divRound(r.amountPaise, step); annualExp += divRound(r.amountPaise * 12, step)
    const last = txns.filter(t => t.recurringId === r.id && t.status === 'POSTED').sort((a, b) => b.dateMillis - a.dateMillis)[0]
    if (last && r.amountPaise > 0) { const pct = changePercent(last.amountPaise, r.amountPaise)!; if (Math.abs(pct) >= 1) changes.push({ ruleId: r.id, expected: r.amountPaise, last: last.amountPaise, pct }) }
  }
  return { activeCount: count, monthlyExpense: monthly, annualExpense: annualExp, monthlyIncome: monthlyInc, burden: percent(monthly, avgMonthlyIncome), changes }
}
export type Candidate = { merchant: string; typical: number; months: number; lastDate: string; possibleDuplicate: boolean }
/**
 * Possible subscriptions not yet set up as recurring payments: a merchant charged in 3+ different months of the last 6,
 * with amounts within 10% of the median. "Possible duplicate" = charged 2+ times at about that amount in the latest month.
 * These are suggestions for the owner to confirm, never facts.
 */
export function recurringCandidates(txns: ATxn[], today: string, known: Set<string>): Candidate[] {
  const from = addMonthsKeep(today.slice(0, 7) + '-01', -5)
  const by = new Map<string, ATxn[]>()
  for (const t of txns) {
    if (t.status !== 'POSTED' || t.type !== 'EXPENSE' || !t.merchant) continue
    const d = istDay(t.dateMillis); if (d < from || d > today) continue
    const k = t.merchant.toLowerCase(); if (known.has(k)) continue
    if (!by.has(k)) by.set(k, []); by.get(k)!.push(t)
  }
  const out: Candidate[] = []
  for (const [, list] of [...by.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const vals = list.map(t => t.amountPaise).sort((a, b) => a - b); const n = vals.length
    const median = n % 2 ? vals[(n - 1) / 2] : divRound(vals[n / 2 - 1] + vals[n / 2], 2)
    const near = list.filter(t => Math.abs(t.amountPaise - median) * 10 <= median)
    const months = new Set(near.map(t => istDay(t.dateMillis).slice(0, 7)))
    if (months.size < 3) continue
    const lastDate = near.map(t => istDay(t.dateMillis)).sort().at(-1)!
    const latestMonth = [...months].sort().at(-1)!
    const inLatest = near.filter(t => istDay(t.dateMillis).startsWith(latestMonth)).length
    out.push({ merchant: list[0].merchant!, typical: median, months: months.size, lastDate, possibleDuplicate: inLatest >= 2 })
  }
  return out
}

// ------------------------------------------------------------------ cash flow (§3.4)
export type MonthFlow = { month: string; income: number; refunds: number; expense: number; invested: number; net: number; archived: boolean }
/** Net cash flow per month = income + refunds − expenses − investments. Transfers between own accounts are left out. */
export function cashFlowByMonth(txns: ATxn[], months: string[], archives: AArchive[] = []): MonthFlow[] {
  return months.map(m => {
    const a = archives.find(x => x.month === m)
    if (a) return { month: m, income: a.income, refunds: a.refunds, expense: a.expense, invested: a.invested, net: a.income + a.refunds - a.expense - a.invested, archived: true }
    const r: DateRange = { start: m + '-01', end: `${m}-${String(lastDayOfMonth(+m.slice(0, 4), +m.slice(5, 7))).padStart(2, '0')}` }
    const s = summary(txns, r)
    return { month: m, income: s.income, refunds: s.refunds, expense: s.grossExpense, invested: s.invested, net: s.income + s.refunds - s.grossExpense - s.invested, archived: false }
  })
}
export type CashMoves = { withdrawn: number; deposited: number; spent: number }
/** Cash account in a period: ATM withdrawals and other transfers in, deposits back to a bank, and spending in cash. */
export function cashMoves(txns: ATxn[], cashAccountId: string | null, r: DateRange): CashMoves {
  const m: CashMoves = { withdrawn: 0, deposited: 0, spent: 0 }
  if (!cashAccountId) return m
  for (const t of txns) {
    if (t.status !== 'POSTED' || !inRange(t.dateMillis, r)) continue
    if (t.type === 'TRANSFER' && t.toAccountId === cashAccountId) m.withdrawn += t.amountPaise
    else if (t.type === 'TRANSFER' && t.accountId === cashAccountId) m.deposited += t.amountPaise
    else if (t.type === 'EXPENSE' && t.accountId === cashAccountId) m.spent += t.amountPaise
  }
  return m
}

export type ASchedule = { label: string; amountPaise: number; income: boolean; frequency: string; anchor: string; next: string | null }
export type ForecastEvent = { date: string; label: string; amountPaise: number; income: boolean }
export type Forecast = {
  start: number; days: number; knownOut: number; expectedIn: number; variable: number; dailyVariable: number
  endWithoutIncome: number; endWithIncome: number; lowest: number; lowestDate: string; events: ForecastEvent[]; series: [string, number][]
}
/**
 * 30-day cash-flow forecast (an estimate). Starts from available money (banks + cash + wallets; credit limits are not money).
 * Known outgoings = recurring payments, premiums/instalments and entered card dues falling in the window; expected income =
 * recurring income rules (shown separately because it is not confirmed). Everyday spending = average daily spend of the
 * last 90 days on expenses not linked to a recurring payment and not in fixed categories. The series assumes expected income arrives.
 */
export function forecast(start: number, today: string, schedules: ASchedule[], cardDues: ForecastEvent[], txns: ATxn[], cats: ACategory[], days = 30): Forecast {
  const end = addDays(today, days - 1)
  const events: ForecastEvent[] = []
  for (const s of schedules) {
    let d: string | null = s.next && s.next >= today ? s.next : s.next && s.next < today ? today : nextOccurrence(s.anchor, s.frequency, today)
    let guard = 0
    while (d && d <= end && guard++ < 400) {
      events.push({ date: d, label: s.label, amountPaise: s.amountPaise, income: s.income })
      const step = freqMonths(s.frequency); if (step === 0) break
      d = nextOccurrence(s.anchor, s.frequency, addDays(d, 1))
    }
  }
  for (const c of cardDues) if (c.date >= today && c.date <= end) events.push(c)
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
  const byId = new Map(cats.map(c => [c.id, c]))
  const histR: DateRange = { start: addDays(today, -90), end: addDays(today, -1) }
  let variableSum = 0
  for (const l of expenseLines(txns, histR)) if (!l.t.recurringId && !isFixedCategory(l.categoryId, byId)) variableSum += l.amountPaise
  const dailyVariable = divRound(variableSum, 90)
  const knownOut = events.filter(e => !e.income).reduce((a, e) => a + e.amountPaise, 0)
  const expectedIn = events.filter(e => e.income).reduce((a, e) => a + e.amountPaise, 0)
  const variable = dailyVariable * days
  const series: [string, number][] = []
  let bal = start, lowest = start, lowestDate = today
  for (let i = 0; i < days; i++) {
    const d = addDays(today, i)
    for (const e of events) if (e.date === d) bal += e.income ? e.amountPaise : -e.amountPaise
    bal -= dailyVariable
    series.push([d, bal]); if (bal < lowest) { lowest = bal; lowestDate = d }
  }
  return { start, days, knownOut, expectedIn, variable, dailyVariable, endWithoutIncome: start - knownOut - variable, endWithIncome: start - knownOut - variable + expectedIn, lowest, lowestDate, events, series }
}

// ------------------------------------------------------------------ goals (§3.7)
export type GoalReport = {
  saved: number; remaining: number; pct: number; requiredMonthly: number | null; monthlyPace: number
  projectedDate: string | null; onTrack: boolean | null
}
/**
 * Saved = contributions − withdrawals. Required monthly = remaining ÷ months until the target month (at least 1).
 * Pace = contributions of the last 3 months ÷ 3. Projected completion = today + remaining ÷ pace months (rounded up);
 * null when there is no pace. On track = projected completion no later than the target date.
 */
export function goalReport(targetPaise: number, contributions: { amountPaise: number; dateMillis: number }[], targetDate: string | null, today: string): GoalReport {
  const saved = contributions.reduce((a, c) => a + c.amountPaise, 0)
  const remaining = Math.max(0, targetPaise - saved)
  const pct = Math.min(100, percent(saved, targetPaise) ?? 0)
  let requiredMonthly: number | null = null
  if (targetDate) { const months = Math.max(1, (+targetDate.slice(0, 4) - +today.slice(0, 4)) * 12 + (+targetDate.slice(5, 7) - +today.slice(5, 7))); requiredMonthly = remaining === 0 ? 0 : divRound(remaining, months) }
  const from = addMonthsKeep(today, -3)
  const recent = contributions.filter(c => { const d = istDay(c.dateMillis); return d > from && d <= today }).reduce((a, c) => a + c.amountPaise, 0)
  const pace = Math.max(0, divRound(recent, 3))
  const projectedDate = remaining === 0 ? today : pace > 0 ? addMonthsKeep(today, Math.ceil(remaining / pace)) : null
  return { saved, remaining, pct, requiredMonthly, monthlyPace: pace, projectedDate, onTrack: targetDate && projectedDate ? projectedDate <= targetDate : null }
}

// ------------------------------------------------------------------ goal simulator (1.5.0, spec phase 8)
export type GoalSimulation = { monthlyPaise: number; remaining: number; months: number | null; projectedDate: string | null; onTrack: boolean | null; monthsVsTarget: number | null }
/** What-if for one goal: saving `monthlyPaise` every month from today. monthsVsTarget > 0 = that many months late, < 0 = early. */
export function goalSimulation(targetPaise: number, contributions: { amountPaise: number; dateMillis: number }[], targetDate: string | null, today: string, monthlyPaise: number): GoalSimulation {
  const remaining = goalReport(targetPaise, contributions, targetDate, today).remaining
  const months = remaining === 0 ? 0 : monthlyPaise > 0 ? Math.floor((remaining + monthlyPaise - 1) / monthlyPaise) : null
  const projectedDate = months === null ? null : addMonthsKeep(today, months)
  const monthsVsTarget = targetDate && projectedDate ? (+projectedDate.slice(0, 4) - +targetDate.slice(0, 4)) * 12 + (+projectedDate.slice(5, 7) - +targetDate.slice(5, 7)) : null
  return { monthlyPaise: Math.max(0, monthlyPaise), remaining, months, projectedDate, onTrack: targetDate && projectedDate ? projectedDate <= targetDate : null, monthsVsTarget }
}
/** Slider scale for the simulator: max = the largest of 2× required, 2× recent pace and remaining ÷ 6, rounded up to ₹1,000 and
 *  never above the remaining amount rounded up to ₹1,000; step ₹500 up to ₹50,000, ₹1,000 up to ₹2 lakh, else ₹5,000. Start = pace, else required. */
export function goalSimulatorScale(g: GoalReport): { max: number; step: number; start: number } {
  if (g.remaining === 0) return { max: 0, step: 50_000, start: 0 }
  const up = (v: number, to: number) => Math.floor((v + to - 1) / to) * to
  const want = Math.max(2 * (g.requiredMonthly ?? 0), 2 * g.monthlyPace, Math.floor((g.remaining + 5) / 6), 100_000)
  const max = Math.min(up(want, 100_000), up(g.remaining, 100_000))
  const step = max <= 5_000_000 ? 50_000 : max <= 20_000_000 ? 100_000 : 500_000
  const start = Math.min(max, Math.max(step, up(g.monthlyPace > 0 ? g.monthlyPace : g.requiredMonthly ?? Math.floor(max / 2), step)))
  return { max, step, start }
}

// ------------------------------------------------------------------ spending heatmap (1.5.0, spec phase 8)
/** One calendar day: gross POSTED expense (as dailySpend), how many expenses, intensity 0–4, and whether it is after today. */
export type HeatDay = { date: string; amountPaise: number; count: number; level: number; future: boolean }
/** leadingBlanks = empty cells before the first day in a Monday-first week grid. */
export type Heatmap = { range: DateRange; leadingBlanks: number; days: HeatDay[]; total: number; max: number; spendDays: number }
/**
 * Calendar of daily spending for `r` (normally one month). Level 0 = nothing spent; otherwise 1–4 by rank among the
 * days with spending (1 + 4 × days-spending-less ÷ spending-days, integer), so one large rent day does not flatten the rest.
 */
export function spendHeatmap(txns: ATxn[], r: DateRange, today: string): Heatmap {
  const amt = new Map<string, number>(), cnt = new Map<string, number>()
  for (const t of txns) if (t.status === 'POSTED' && t.type === 'EXPENSE' && inRange(t.dateMillis, r)) {
    const d = istDay(t.dateMillis); amt.set(d, (amt.get(d) ?? 0) + t.amountPaise); cnt.set(d, (cnt.get(d) ?? 0) + 1)
  }
  const spent = [...amt.values()].filter(v => v > 0)
  const n = spent.length
  const days: HeatDay[] = Array.from({ length: dayNum(r.end) - dayNum(r.start) + 1 }, (_, i) => {
    const d = addDays(r.start, i); const a = amt.get(d) ?? 0
    const level = a <= 0 ? 0 : Math.min(4, 1 + Math.floor(4 * spent.filter(v => v < a).length / n))
    return { date: d, amountPaise: a, count: cnt.get(d) ?? 0, level, future: d > today }
  })
  const dow = (new Date(r.start + 'T00:00:00Z').getUTCDay() + 6) % 7
  return { range: r, leadingBlanks: dow, days, total: spent.reduce((x, v) => x + v, 0), max: n ? Math.max(...spent) : 0, spendDays: n }
}
/** The POSTED expenses behind one heatmap day, largest first (then earliest, then id). */
export function dayExpenses<T extends ATxn>(txns: T[], day: string): T[] {
  return txns.filter(t => t.status === 'POSTED' && t.type === 'EXPENSE' && istDay(t.dateMillis) === day)
    .sort((a, b) => b.amountPaise - a.amountPaise || a.dateMillis - b.dateMillis || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// ------------------------------------------------------------------ essential / discretionary (§3.2)
/** Expense lines by the owner's classes; a subcategory inherits its parent's class; unclassified is reported, not guessed. */
export function spendClasses(txns: ATxn[], cats: ACategory[], classes: Map<string, string>, r: DateRange) {
  const byId = new Map(cats.map(c => [c.id, c]))
  let essential = 0, discretionary = 0, unclassified = 0
  for (const l of expenseLines(txns, r)) {
    const cls = classes.get(l.categoryId) ?? (byId.get(l.categoryId)?.parentId ? classes.get(byId.get(l.categoryId)!.parentId!) : undefined)
    if (cls === 'ESSENTIAL') essential += l.amountPaise; else if (cls === 'DISCRETIONARY') discretionary += l.amountPaise; else unclassified += l.amountPaise
  }
  return { essential, discretionary, unclassified }
}

// ------------------------------------------------------------------ data quality (§3.8)
export type Quality = {
  bySource: [string, number][]; confidence: { high: number; check: number; low: number }
  pending: number; review: number; duplicates: number; uncategorised: number; unknownMerchant: number
  unmatchedRefunds: number; missingAccount: number; total: number
}
/** Capture sources, confidence bands (95+, 80–94, below 80), queues and incomplete records. Rejected items are ignored. */
export function dataQuality(txns: ATxn[]): Quality {
  const src = new Map<string, number>()
  const q: Quality = { bySource: [], confidence: { high: 0, check: 0, low: 0 }, pending: 0, review: 0, duplicates: 0, uncategorised: 0, unknownMerchant: 0, unmatchedRefunds: 0, missingAccount: 0, total: 0 }
  for (const t of txns) {
    if (t.status === 'REJECTED') continue
    q.total++
    const s = (t.sources ?? 'MANUAL').split(',')[0] || 'MANUAL'; src.set(s, (src.get(s) ?? 0) + 1)
    if (s !== 'MANUAL') { const c = t.confidence ?? 100; if (c >= 95) q.confidence.high++; else if (c >= 80) q.confidence.check++; else q.confidence.low++ }
    if (t.status === 'PENDING_VERIFICATION') q.pending++
    else if (t.status === 'NEEDS_REVIEW') q.review++
    else if (t.status === 'SUSPECTED_DUPLICATE') q.duplicates++
    if (t.status !== 'POSTED') continue
    if (t.type === 'EXPENSE' && (!t.categoryId || t.categoryId === 'other') && !t.splits.length) q.uncategorised++
    if (t.type === 'EXPENSE' && !t.merchant) q.unknownMerchant++
    if (t.type === 'REFUND' && !t.linkedTxnId) q.unmatchedRefunds++
    if (t.type !== 'TRANSFER' && !t.accountId) q.missingAccount++
  }
  q.bySource = sortDesc([...src.entries()])
  return q
}

// ------------------------------------------------------------------ financial health score (§3.1)
export type HealthComponent = { key: string; weight: number; score: number | null; detail: string }
export type Health = { score: number | null; components: HealthComponent[]; coveredWeight: number }
const lin = (v: number, bad: number, good: number) => Math.max(0, Math.min(100, divRound((v - bad) * 100, good - bad)))
/**
 * Transparent score from the components that have data (weights are product-design proposals, spec §3.1):
 * savings rate 25 (0% → 0, 30%+ → 100), budget adherence 20 (as is), emergency liquidity 20 (available ÷ emergency-fund
 * target, only when the owner set essential monthly spending and an emergency goal), debt management 15 (card utilisation
 * 90%+ → 0, 10% or less → 100, only with card limits), recurring burden 10 (60%+ → 0, 20% or less → 100) and spending
 * stability 10 (variation 200%+ → 0, 50% or less → 100). Score = weighted average of available components; none when
 * less than half the weight has data.
 */
export function healthScore(i: { savingsRate: number | null; adherence: number | null; liquidity: number; emergencyTarget: number | null; essentialMonthly: number | null; utilisation: number | null; burden: number | null; volatility: number | null }): Health {
  const em = i.emergencyTarget && i.emergencyTarget > 0 && i.essentialMonthly && i.essentialMonthly > 0 ? Math.min(100, percent(Math.max(0, i.liquidity), i.emergencyTarget) ?? 0) : null
  const c: HealthComponent[] = [
    { key: 'savings', weight: 25, score: i.savingsRate === null ? null : lin(i.savingsRate, 0, 30), detail: i.savingsRate === null ? 'No income in this period' : `Savings rate ${i.savingsRate}%` },
    { key: 'budgets', weight: 20, score: i.adherence, detail: i.adherence === null ? 'No budgets set' : `${i.adherence}% of budgets within limit` },
    { key: 'emergency', weight: 20, score: em, detail: em === null ? 'Set essential monthly spending and an emergency-fund goal' : `Available money covers ${em}% of the emergency fund` },
    { key: 'debt', weight: 15, score: i.utilisation === null ? null : lin(i.utilisation, 90, 10), detail: i.utilisation === null ? 'Add credit limits to your cards' : `Card utilisation ${i.utilisation}%` },
    { key: 'recurring', weight: 10, score: i.burden === null ? null : lin(i.burden, 60, 20), detail: i.burden === null ? 'No income to compare with' : `Recurring payments take ${i.burden}% of income` },
    { key: 'stability', weight: 10, score: i.volatility === null ? null : lin(i.volatility, 200, 50), detail: i.volatility === null ? 'Not enough spending days' : `Day-to-day variation ${i.volatility}%` },
  ]
  const have = c.filter(x => x.score !== null); const w = have.reduce((a, x) => a + x.weight, 0)
  return { score: w >= 50 ? divRound(have.reduce((a, x) => a + x.weight * (x.score as number), 0), w) : null, components: c, coveredWeight: w }
}
