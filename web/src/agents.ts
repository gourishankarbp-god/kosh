// Kosh Intelligence (2.0 release 3, 1.4.0): local specialist agents, a lightweight orchestrator and the report builder.
// Mirrored line for line by app/src/main/java/com/prash/kosh/engine/Agents.kt and checked by the parity fixture.
// Agents are deterministic and run on the device; they never change data. Each finding carries the evidence numbers;
// the screens turn findings into words, and Gemini (optional) only rephrases the findings it is given.
import * as A from './analytics'

export type AgentId = 'TRANSACTIONS' | 'SPENDING' | 'BUDGET' | 'SUBSCRIPTIONS' | 'SAVINGS' | 'CARDS' | 'ANOMALY' | 'QUALITY'
/** severity: 3 = act now, 2 = worth a look, 1 = for information. impact = rupee size in paise, used for ranking. */
export type AgentFinding = { agent: AgentId; kind: string; severity: number; impact: number; ref: string | null; values: number[] }

export type AgentGoal = { name: string; targetPaise: number; targetDate: string | null; contributions: { amountPaise: number; dateMillis: number }[] }
export type AgentInput = {
  txns: A.ATxn[]; cats: A.ACategory[]; range: A.DateRange; today: string; archives: A.AArchive[]
  budgets: A.ABudget[]; cards: A.ACard[]; rules: A.ARule[]; avgMonthlyIncome: number; goals: AgentGoal[]
  unknownMessages: number; daysSinceSync: number | null; daysSinceBackup: number | null; options?: A.BehaviourOptions
}

const MIN_UNUSUAL_PAISE = 100_000      // ₹1,000
const MIN_NEW_MERCHANT_PAISE = 500_000 // ₹5,000
export const ANOMALY_BASELINE_DAYS = 90

/** Every agent, then ranked by the orchestrator: severity, then rupee impact, then agent and kind (stable order). */
export function runAgents(i: AgentInput): AgentFinding[] {
  const out: AgentFinding[] = [
    ...transactionAgent(i), ...spendingAgent(i), ...budgetAgent(i), ...subscriptionAgent(i),
    ...savingsAgent(i), ...cardAgent(i), ...anomalyAgent(i), ...qualityAgent(i),
  ]
  return out.sort((a, b) => b.severity - a.severity || b.impact - a.impact || (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0) ||
    (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || ((a.ref ?? '') < (b.ref ?? '') ? -1 : (a.ref ?? '') > (b.ref ?? '') ? 1 : 0))
}

const cutOf = (i: AgentInput): A.DateRange => ({ start: i.range.start, end: i.today < i.range.end ? i.today : i.range.end })

/** Transaction Intelligence: what is waiting in Check/Review/duplicates, and unread messages that mention money. */
export function transactionAgent(i: AgentInput): AgentFinding[] {
  const waiting = i.txns.filter(t => t.status === 'PENDING_VERIFICATION' || t.status === 'NEEDS_REVIEW' || t.status === 'SUSPECTED_DUPLICATE')
  const out: AgentFinding[] = []
  if (waiting.length) out.push({ agent: 'TRANSACTIONS', kind: 'REVIEW_WAITING', severity: 2, impact: waiting.reduce((a, t) => a + t.amountPaise, 0), ref: null, values: [waiting.length, waiting.reduce((a, t) => a + t.amountPaise, 0)] })
  if (i.unknownMessages > 0) out.push({ agent: 'TRANSACTIONS', kind: 'UNKNOWN_MESSAGES', severity: 1, impact: 0, ref: null, values: [i.unknownMessages] })
  return out
}

/** Spending Behaviour: category growth, small purchases, merchant concentration (observations, not judgements). */
export function spendingAgent(i: AgentInput): AgentFinding[] {
  const out: AgentFinding[] = []
  for (const f of A.findings(i.txns, i.cats, i.range, i.today, i.options)) {
    if (f.kind === 'CATEGORY_UP') out.push({ agent: 'SPENDING', kind: 'CATEGORY_UP', severity: 2, impact: f.cur - f.prev, ref: f.categoryId, values: [f.cur, f.prev, f.pct] })
    if (f.kind === 'SMALL_TICKET_UP') out.push({ agent: 'SPENDING', kind: 'SMALL_TICKET_UP', severity: 1, impact: f.cur - f.prev, ref: null, values: [f.cur, f.prev, f.pct] })
  }
  const b = A.behaviour(i.txns, i.cats, cutOf(i), i.today, i.options)
  if (b.count >= 10 && b.merchantConcentration !== null && b.merchantConcentration >= 60)
    out.push({ agent: 'SPENDING', kind: 'MERCHANT_CONCENTRATION', severity: 1, impact: b.topMerchants.reduce((a, m) => a + m[1], 0), ref: b.topMerchants[0]?.[0] ?? null, values: [b.merchantConcentration] })
  return out
}

/** Budget Predictor: month-end projection, budgets over or close to their limit, and the safe daily amount. */
export function budgetAgent(i: AgentInput): AgentFinding[] {
  if (!i.budgets.length) return []
  const ym = i.today.slice(0, 7)
  const month: A.DateRange = { start: ym + '-01', end: A.addDays(A.addMonthsKeep(ym + '-01', 1), -1) }
  const s = A.budgetSummary(i.budgets, month, i.today)
  const out: AgentFinding[] = []
  if (s.overrunLikely && s.projected !== null) out.push({ agent: 'BUDGET', kind: 'OVERRUN_LIKELY', severity: 3, impact: s.projected - s.available, ref: null, values: [s.projected, s.available] })
  const byCat = new Map(i.budgets.map(b => [b.categoryId, b]))
  for (const c of s.over) { const b = byCat.get(c)!; out.push({ agent: 'BUDGET', kind: 'OVER', severity: 3, impact: b.spentPaise - b.availablePaise, ref: c, values: [b.spentPaise, b.availablePaise] }) }
  for (const c of s.approaching) { const b = byCat.get(c)!; out.push({ agent: 'BUDGET', kind: 'APPROACHING', severity: 2, impact: b.availablePaise - b.spentPaise, ref: c, values: [A.percent(b.spentPaise, b.availablePaise) ?? 0, b.availablePaise - b.spentPaise] }) }
  if (s.safeDaily !== null && s.remaining > 0) out.push({ agent: 'BUDGET', kind: 'SAFE_DAILY', severity: 1, impact: 0, ref: null, values: [s.safeDaily, s.daysLeft] })
  return out
}

/** Subscription Intelligence: changed amounts, possible duplicates, repeating payments not yet set up, recurring burden. */
export function subscriptionAgent(i: AgentInput): AgentFinding[] {
  const out: AgentFinding[] = []
  const r = A.recurringReport(i.rules, i.txns, i.avgMonthlyIncome)
  for (const c of r.changes) out.push({ agent: 'SUBSCRIPTIONS', kind: 'AMOUNT_CHANGED', severity: c.pct > 0 ? 2 : 1, impact: Math.abs(c.last - c.expected), ref: c.ruleId, values: [c.expected, c.last, c.pct] })
  const known = new Set(i.rules.flatMap(x => [x.name.toLowerCase(), ...(x.merchant ? [x.merchant.toLowerCase()] : [])]))
  for (const c of A.recurringCandidates(i.txns, i.today, known)) {
    if (c.possibleDuplicate) out.push({ agent: 'SUBSCRIPTIONS', kind: 'POSSIBLE_DUPLICATE', severity: 2, impact: c.typical, ref: c.merchant, values: [c.typical, c.months] })
    else out.push({ agent: 'SUBSCRIPTIONS', kind: 'NEW_RECURRING', severity: 1, impact: c.typical, ref: c.merchant, values: [c.typical, c.months] })
  }
  if (r.burden !== null && r.burden >= 40) out.push({ agent: 'SUBSCRIPTIONS', kind: 'BURDEN_HIGH', severity: 2, impact: r.monthlyExpense, ref: null, values: [r.burden, r.monthlyExpense] })
  return out
}

/** Savings Coach: spending more than earned, savings-rate changes, goals behind their date. */
export function savingsAgent(i: AgentInput): AgentFinding[] {
  const out: AgentFinding[] = []
  const s = A.summary(i.txns, cutOf(i), i.archives)
  if (s.income > 0 && s.netSavings < 0) out.push({ agent: 'SAVINGS', kind: 'NEGATIVE_SAVINGS', severity: 3, impact: -s.netSavings, ref: null, values: [s.netSavings, s.income] })
  for (const f of A.findings(i.txns, i.cats, i.range, i.today, i.options)) {
    if (f.kind === 'SAVINGS_RATE') out.push({ agent: 'SAVINGS', kind: f.cur > f.prev ? 'RATE_UP' : 'RATE_DOWN', severity: f.cur > f.prev ? 1 : 2, impact: 0, ref: null, values: [f.cur, f.prev] })
  }
  for (const g of i.goals) {
    const r = A.goalReport(g.targetPaise, g.contributions, g.targetDate, i.today)
    if (r.onTrack === false && r.requiredMonthly !== null) out.push({ agent: 'SAVINGS', kind: 'GOAL_BEHIND', severity: 2, impact: r.remaining, ref: g.name, values: [r.requiredMonthly, r.monthlyPace, r.remaining] })
  }
  return out
}

/** Credit Card Agent: due dates, high use of the limit, fees and interest, missing limits. Never suggests paying only the minimum. */
export function cardAgent(i: AgentInput): AgentFinding[] {
  const out: AgentFinding[] = []
  for (const c of i.cards) {
    const r = A.cardReport(c, i.txns, i.cats, i.range, i.today)
    if (r.dueSoon && r.totalDue !== null) out.push({ agent: 'CARDS', kind: 'DUE_SOON', severity: r.daysToDue !== null && r.daysToDue <= 3 ? 3 : 2, impact: r.totalDue, ref: c.accountId, values: [r.totalDue, r.daysToDue ?? 0] })
    if (r.utilisation !== null && r.utilisation >= 30) out.push({ agent: 'CARDS', kind: 'HIGH_UTILISATION', severity: r.utilisation >= 70 ? 3 : 2, impact: r.outstanding, ref: c.accountId, values: [r.utilisation, r.outstanding] })
    if (r.fees + r.interest > 0) out.push({ agent: 'CARDS', kind: 'FEES', severity: 2, impact: r.fees + r.interest, ref: c.accountId, values: [r.fees, r.interest] })
    if (r.limit === null) out.push({ agent: 'CARDS', kind: 'NO_LIMIT', severity: 1, impact: 0, ref: c.accountId, values: [] })
  }
  return out
}

/**
 * Anomaly Detector (local rules, visible baseline): in the period so far, a payment at least 3× the merchant's median over the
 * previous 90 days (3+ earlier payments, ₹1,000+), or a first payment of ₹5,000+ to a merchant not seen in the previous 180 days.
 * Findings say "unusual", never "fraud".
 */
export function anomalyAgent(i: AgentInput): AgentFinding[] {
  const cut = cutOf(i); const out: AgentFinding[] = []
  const exp = i.txns.filter(t => t.status === 'POSTED' && t.type === 'EXPENSE' && t.merchant)
  for (const t of exp.filter(t => A.inRange(t.dateMillis, cut)).sort((a, b) => a.dateMillis - b.dateMillis || (a.id < b.id ? -1 : 1))) {
    const day = A.istDay(t.dateMillis); const m = t.merchant!.toLowerCase()
    const before = (days: number) => exp.filter(x => x.merchant!.toLowerCase() === m && x.id !== t.id && x.dateMillis < t.dateMillis && A.istDay(x.dateMillis) >= A.addDays(day, -days))
    const base = before(ANOMALY_BASELINE_DAYS).map(x => x.amountPaise).sort((a, b) => a - b)
    if (base.length >= 3) {
      const n = base.length; const median = n % 2 ? base[(n - 1) / 2] : A.divRound(base[n / 2 - 1] + base[n / 2], 2)
      if (t.amountPaise >= MIN_UNUSUAL_PAISE && t.amountPaise >= 3 * median) out.push({ agent: 'ANOMALY', kind: 'UNUSUAL_AMOUNT', severity: 2, impact: t.amountPaise - median, ref: t.id, values: [t.amountPaise, median, ANOMALY_BASELINE_DAYS] })
    } else if (before(180).length === 0 && t.amountPaise >= MIN_NEW_MERCHANT_PAISE) {
      out.push({ agent: 'ANOMALY', kind: 'NEW_MERCHANT_LARGE', severity: 1, impact: t.amountPaise, ref: t.id, values: [t.amountPaise] })
    }
  }
  return out
}

/** Data Quality: incomplete records, stale sync or backup (from real app state passed in). Never alters records. */
export function qualityAgent(i: AgentInput): AgentFinding[] {
  const q = A.dataQuality(i.txns); const out: AgentFinding[] = []
  if (q.uncategorised > 0) out.push({ agent: 'QUALITY', kind: 'UNCATEGORISED', severity: 1, impact: 0, ref: null, values: [q.uncategorised] })
  if (q.unmatchedRefunds > 0) out.push({ agent: 'QUALITY', kind: 'UNMATCHED_REFUNDS', severity: 1, impact: 0, ref: null, values: [q.unmatchedRefunds] })
  if (i.daysSinceSync !== null && i.daysSinceSync >= 3) out.push({ agent: 'QUALITY', kind: 'SYNC_STALE', severity: 2, impact: 0, ref: null, values: [i.daysSinceSync] })
  if (i.daysSinceBackup === null) out.push({ agent: 'QUALITY', kind: 'NO_BACKUP', severity: 1, impact: 0, ref: null, values: [] })
  else if (i.daysSinceBackup >= 7) out.push({ agent: 'QUALITY', kind: 'BACKUP_STALE', severity: 2, impact: 0, ref: null, values: [i.daysSinceBackup] })
  return out
}

// ------------------------------------------------------------------ Financial Report Agent
export type ReportKind = 'WEEK' | 'LAST_WEEK' | 'MONTH' | 'LAST_MONTH' | 'FY' | 'LAST_FY'
/** Weeks run Monday–Sunday (IST); months are calendar months; financial years April–March. */
export function reportRange(kind: ReportKind, today: string): A.DateRange {
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7 // Monday = 0
  const monday = A.addDays(today, -dow)
  const ym = today.slice(0, 7); const monthEnd = (s: string) => A.addDays(A.addMonthsKeep(s, 1), -1)
  switch (kind) {
    case 'WEEK': return { start: monday, end: A.addDays(monday, 6) }
    case 'LAST_WEEK': return { start: A.addDays(monday, -7), end: A.addDays(monday, -1) }
    case 'MONTH': return { start: ym + '-01', end: monthEnd(ym + '-01') }
    case 'LAST_MONTH': { const s = A.addMonthsKeep(ym + '-01', -1); return { start: s, end: monthEnd(s) } }
    case 'FY': return A.fyRange(today)
    case 'LAST_FY': { const f = A.fyRange(today); return A.fyRange(A.addDays(f.start, -1)) }
  }
}
export type CategoryChange = { categoryId: string; amount: number; previous: number; change: number | null }
export type Report = {
  range: A.DateRange; previous: A.DateRange; complete: boolean; daysCovered: number
  summary: A.Summary; previousSummary: A.Summary; incomeChange: number | null; expenseChange: number | null; savingsRateChange: number | null
  categories: CategoryChange[]; topMerchants: [string, number][]; recurringMonthly: number
  coverage: { archivedMonths: number; pendingCount: number; pendingAmount: number; uncategorised: number }
}
/**
 * One report for a period, compared with the comparable previous period (an unfinished period is compared day for day).
 * Coverage says what the figures leave out: archived months (totals only), items still waiting for review, uncategorised spending.
 */
export function buildReport(txns: A.ATxn[], cats: A.ACategory[], range: A.DateRange, today: string, archives: A.AArchive[], rules: A.ARule[], avgMonthlyIncome: number): Report {
  const complete = today > range.end
  const cut: A.DateRange = complete ? range : { start: range.start, end: today < range.start ? range.start : today }
  const previous = A.comparablePrevious(cut)
  const summary = A.summary(txns, range, archives), cutSummary = A.summary(txns, cut, archives), previousSummary = A.summary(txns, previous, archives)
  const cur = A.byTopCategory(txns, cats, range); const prevMap = new Map(A.byTopCategory(txns, cats, previous))
  const curCut = new Map(A.byTopCategory(txns, cats, cut))
  const categories = cur.slice(0, 8).map(([c, v]) => ({ categoryId: c, amount: v, previous: prevMap.get(c) ?? 0, change: A.changePercent(curCut.get(c) ?? 0, prevMap.get(c) ?? 0) }))
  const b = A.behaviour(txns, cats, range, today)
  const pending = txns.filter(t => A.inRange(t.dateMillis, range) && (t.status === 'PENDING_VERIFICATION' || t.status === 'NEEDS_REVIEW' || t.status === 'SUSPECTED_DUPLICATE'))
  const q = A.dataQuality(txns.filter(t => A.inRange(t.dateMillis, range)))
  return {
    range, previous, complete, daysCovered: A.elapsedDays(range, today), summary, previousSummary,
    incomeChange: A.changePercent(cutSummary.income, previousSummary.income), expenseChange: A.changePercent(cutSummary.netExpense, previousSummary.netExpense),
    savingsRateChange: cutSummary.savingsRate !== null && previousSummary.savingsRate !== null ? cutSummary.savingsRate - previousSummary.savingsRate : null,
    categories, topMerchants: b.topMerchants, recurringMonthly: A.recurringReport(rules, txns, avgMonthlyIncome).monthlyExpense,
    coverage: { archivedMonths: summary.archivedMonths, pendingCount: pending.length, pendingAmount: pending.reduce((a, t) => a + t.amountPaise, 0), uncategorised: q.uncategorised },
  }
}

/** Stable fingerprint of findings + period, used to cache Gemini's wording (unchanged data → no new AI call). */
export function findingsKey(range: A.DateRange, f: AgentFinding[]): string {
  const s = range.start + range.end + f.map(x => `${x.agent}|${x.kind}|${x.ref ?? ''}|${x.values.join(',')}`).join(';')
  let h = 5381; for (let k = 0; k < s.length; k++) h = ((h * 33) ^ s.charCodeAt(k)) >>> 0
  return range.start + '_' + range.end + '_' + h.toString(16)
}
