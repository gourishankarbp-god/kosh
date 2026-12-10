// Kosh Intelligence on the web (1.4.0): ranked agent findings with evidence, an optional briefing worded by the on-device model, and the
// summary report. Findings and reports come from agents.ts (same as the phone's Agents.kt, checked by the parity fixture).
import { useEffect, useMemo, useState } from 'react'
import { useDb, useHide, go } from './app'
import type { LocalDb } from './db'
import * as A from './analytics'
import * as G from './agents'
import * as AI from './ai'
import { categories, istDate, money } from './logic'
import { analyticsArchives, analyticsBudgets, analyticsCats, analyticsRules, analyticsTxns, avgMonthlyIncome, behaviourOptions, cardInputs, PERIODS, periodRange, prefs, rangeLabel, type Period } from './metrics'
import { Card } from './pages/ui'

const rs = (p: number) => money(p, { paise: false })
const NAMES: Record<string, string> = { TRANSACTIONS: 'Transactions', SPENDING: 'Spending', BUDGET: 'Budgets', SUBSCRIPTIONS: 'Subscriptions', SAVINGS: 'Savings coach', CARDS: 'Credit cards', ANOMALY: 'Unusual activity', QUALITY: 'Data quality' }

/** Everything the agents need, gathered from local data (spec §7: local first). Backups are a phone feature: not judged here. */
export function agentInput(db: LocalDb, range: A.DateRange, today = istDate(Date.now())): G.AgentInput {
  const contrib = db.rows('goal_contributions')
  return {
    txns: analyticsTxns(db), cats: analyticsCats(db), range, today, archives: analyticsArchives(db), budgets: analyticsBudgets(db),
    cards: cardInputs(db).map(x => x.c), rules: analyticsRules(db), avgMonthlyIncome: avgMonthlyIncome(analyticsTxns(db), today),
    goals: db.rows('savings_goals').filter(g => !g.archived).map(g => ({ name: g.name, targetPaise: g.targetPaise, targetDate: g.targetDate ?? null,
      contributions: contrib.filter(c => c.goalId === g.uid).map(c => ({ amountPaise: c.amountPaise, dateMillis: c.dateMillis })) })),
    unknownMessages: AI.unknownMessages(db).length,
    daysSinceSync: db.connected && db.state.lastSyncAt ? Math.floor((Date.now() - db.state.lastSyncAt) / 86_400_000) : null,
    daysSinceBackup: 0, options: behaviourOptions(prefs(db)),
  }
}

type Described = { title: string; detail: string; open: string | null }
/** A finding in words (same wording as the phone). Never says "fraud". */
export function describe(db: LocalDb, f: G.AgentFinding, small: number): Described {
  const v = f.values; const r = f.ref ?? ''; const cats = categories(db)
  const cat = (id: string) => cats.get(id)?.name ?? id
  const acct = (id: string) => db.get('accounts', id)?.name ?? 'Card'
  const rule = (id: string) => db.get('recurring_rules', id)?.name ?? 'A payment'
  const merchant = (id: string) => db.get('transactions', id)?.merchantName as string | undefined
  const s = (n: number) => n === 1 ? '' : 's'
  switch (f.kind) {
    case 'REVIEW_WAITING': return { title: `${v[0]} transaction${s(v[0])} need your review`, detail: `Worth ${rs(v[1])}. They are not counted until you approve them.`, open: 'review' }
    case 'UNKNOWN_MESSAGES': return { title: `${v[0]} skipped message${s(v[0])} mention an amount`, detail: 'Below, AI can read them with identifiers masked; anything found waits in Review.', open: null }
    case 'CATEGORY_UP': return { title: `${cat(r)} spending is up ${v[2]}%`, detail: `${rs(v[1])} → ${rs(v[0])}, compared with the same days of the previous period.`, open: 'insights' }
    case 'SMALL_TICKET_UP': return { title: `Small purchases (under ${rs(small)}) are up ${v[2]}%`, detail: `${rs(v[1])} → ${rs(v[0])}.`, open: 'insights' }
    case 'MERCHANT_CONCENTRATION': return { title: `Three merchants take ${v[0]}% of spending`, detail: `Led by ${r}.`, open: 'insights' }
    case 'OVERRUN_LIKELY': return { title: 'Budgets may run over this month', detail: `At this pace about ${rs(v[0])} against ${rs(v[1])} (an estimate).`, open: 'budgets' }
    case 'OVER': return { title: `${cat(r)} is over budget`, detail: `${rs(v[0])} spent of ${rs(v[1])}.`, open: 'budgets' }
    case 'APPROACHING': return { title: `${cat(r)} budget is ${v[0]}% used`, detail: `${rs(v[1])} left this month.`, open: 'budgets' }
    case 'SAFE_DAILY': return { title: `Safe to spend ${rs(v[0])} a day`, detail: `Across your budgets, for the ${v[1]} days left (today included).`, open: 'budgets' }
    case 'AMOUNT_CHANGED': return { title: `${rule(r)} changed by ${v[2] > 0 ? '+' : ''}${v[2]}%`, detail: `Set at ${rs(v[0])}, last paid ${rs(v[1])}. Update the recurring payment if this is the new price.`, open: 'recurring' }
    case 'POSSIBLE_DUPLICATE': return { title: `${r} charged twice this month`, detail: `Usually about ${rs(v[0])} a month — check it is not a duplicate.`, open: 'txns' }
    case 'NEW_RECURRING': return { title: `${r} repeats most months`, detail: `About ${rs(v[0])} in ${v[1]} of the last 6 months. Add it as a recurring payment to plan for it.`, open: 'recurring' }
    case 'BURDEN_HIGH': return { title: `Recurring payments take ${v[0]}% of income`, detail: `${rs(v[1])} a month is already committed.`, open: 'recurring' }
    case 'NEGATIVE_SAVINGS': return { title: 'Spending is more than income so far', detail: `Short by ${rs(-v[0])} this period (income ${rs(v[1])}).`, open: 'insights' }
    case 'RATE_UP': return { title: `Savings rate improved: ${v[1]}% → ${v[0]}%`, detail: 'Compared with the same days of the previous period.', open: 'insights' }
    case 'RATE_DOWN': return { title: `Savings rate fell: ${v[1]}% → ${v[0]}%`, detail: 'Compared with the same days of the previous period.', open: 'insights' }
    case 'GOAL_BEHIND': return { title: `${r} is behind its date`, detail: `Needs ${rs(v[0])} a month; recent pace ${rs(v[1])}. ${rs(v[2])} still to go.`, open: 'goals' }
    case 'DUE_SOON': return { title: `${acct(r)} bill due ${v[1] === 0 ? 'today' : `in ${v[1]} day${s(v[1])}`}`, detail: `Total due ${rs(v[0])}. Paying the full amount avoids interest.`, open: 'accounts' }
    case 'HIGH_UTILISATION': return { title: `${acct(r)} is using ${v[0]}% of its limit`, detail: `${rs(v[1])} owed.`, open: 'accounts' }
    case 'FEES': return { title: `${acct(r)}: fees or interest charged`, detail: `${rs(v[0] + v[1])} this period.`, open: 'accounts' }
    case 'NO_LIMIT': return { title: `Add ${acct(r)}'s credit limit`, detail: 'Needed to show how much of the limit you use.', open: 'accounts' }
    case 'UNUSUAL_AMOUNT': return { title: `Unusual payment: ${rs(v[0])}${merchant(r) ? ' at ' + merchant(r) : ''}`, detail: `About ${Math.floor(v[0] / Math.max(1, v[1]))}× the usual ${rs(v[1])} there (last ${v[2]} days). Not necessarily wrong — worth a look.`, open: 'txns' }
    case 'NEW_MERCHANT_LARGE': return { title: `Large first payment: ${rs(v[0])}${merchant(r) ? ' to ' + merchant(r) : ''}`, detail: 'Not seen in the last 180 days. Worth a look.', open: 'txns' }
    case 'UNCATEGORISED': return { title: `${v[0]} saved transaction${v[0] === 1 ? ' has' : 's have'} no category`, detail: 'Categorising them makes insights more accurate.', open: 'txns' }
    case 'UNMATCHED_REFUNDS': return { title: `${v[0]} refund${v[0] === 1 ? ' is' : 's are'} not linked to a purchase`, detail: 'Linking avoids counting them twice.', open: 'txns' }
    case 'SYNC_STALE': return { title: `Last synced ${v[0]} days ago`, detail: 'Sync from Settings to bring in what the phone captured.', open: 'settings' }
    case 'NO_BACKUP': return { title: 'No backup yet', detail: 'Set up an encrypted backup on the phone.', open: null }
    case 'BACKUP_STALE': return { title: `Last backup ${v[0]} days ago`, detail: 'Back up again on the phone.', open: null }
    default: return { title: f.kind, detail: v.join(', '), open: null }
  }
}
const hideAmounts = (s: string, hide: boolean) => hide ? s.replace(/-?₹[\d,]+(\.\d+)?/g, '₹ ••••') : s

/** Kosh Intelligence panel (spec §4.6, §7). Calls onLines with the findings in words, for the Q&A agent. */
export function IntelligencePanel({ onLines }: { onLines?: (lines: string[]) => void }) {
  const db = useDb(); const { hide } = useHide()
  const [p, setP] = useState<Period>('THIS_MONTH')
  const range = periodRange(p)
  const today = istDate(Date.now())
  const input = agentInput(db, range, today)
  const findings = useMemo(() => G.runAgents(input), [db.version, p]) // eslint-disable-line react-hooks/exhaustive-deps
  const small = input.options?.smallTicketPaise ?? A.DEFAULT_SMALL_TICKET_PAISE
  const described = findings.map(f => [f, describe(db, f, small)] as const)
  const key = G.findingsKey(range, findings)
  const [brief, setBrief] = useState(AI.cachedBriefing(key)); const [busy, setBusy] = useState(false); const [err, setErr] = useState('')
  const [all, setAll] = useState(false)
  useEffect(() => { setBrief(AI.cachedBriefing(key)); onLines?.(described.slice(0, 10).map(([, d]) => `${d.title}. ${d.detail}`)) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const label = (s: number) => s === 3 ? ['Act now', 'sev3'] : s === 2 ? ['Worth a look', 'sev2'] : ['Good to know', 'sev1']
  return <Card title="Kosh Intelligence">
    <div className="chips" role="group" aria-label="Period">{PERIODS.filter(([k]) => k !== 'CUSTOM').map(([k, l]) => <button key={k} className={'chip' + (k === p ? ' on' : '')} aria-pressed={k === p} onClick={() => setP(k)}>{l}</button>)}</div>
    <p className="muted">{rangeLabel(range)} · {findings.length} finding{findings.length === 1 ? '' : 's'} from 8 checks run in this browser</p>
    {!findings.length && <p>Nothing needs attention. Everything checked is in order.</p>}
    {(all ? described : described.slice(0, 6)).map(([f, d], i) => <div key={i} className="finding-card">
      <div><span className={'sev ' + label(f.severity)[1]}>{label(f.severity)[0]}</span> <small className="muted">{NAMES[f.agent]}</small></div>
      <b>{hideAmounts(d.title, hide)}</b><p className="muted">{hideAmounts(d.detail, hide)}</p>
      {d.open && <button className="link" onClick={() => go(d.open!)}>Open →</button>}
    </div>)}
    {described.length > 6 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${described.length}`}</button>}
    <p className="muted">Figures are calculated in this browser from saved transactions; items waiting for review are not counted. Kosh never changes your records on its own.</p>
    {findings.length > 0 && (brief ? <div className="answer"><b>Briefing</b>{'\n'}{hideAmounts(brief.text, hide)}<small className="muted">{'\n'}Worded in this browser from the findings above · {new Date(brief.at).toLocaleString('en-IN')}</small></div>
      : AI.readyLlm() ? <button className="primary" disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { setBrief(await AI.briefing(key, rangeLabel(range), described.slice(0, 8).map(([, d]) => `${d.title}. ${d.detail}`))) } catch (e: any) { setErr(e.message) } setBusy(false) }}>{busy ? 'Writing…' : 'Brief me'}</button>
      : <p className="muted">Start the on-device model below for a written briefing.</p>)}
    {err && <p className="err">{err}</p>}
  </Card>
}

// ------------------------------------------------------------------ Financial Report Agent
const KINDS: [G.ReportKind, string][] = [['WEEK', 'This week'], ['LAST_WEEK', 'Last week'], ['MONTH', 'This month'], ['LAST_MONTH', 'Last month'], ['FY', 'This FY'], ['LAST_FY', 'Last FY']]
export function reportText(db: LocalDb, r: G.Report, label: string): string {
  const cats = categories(db); const s = r.summary
  const ch = (v: number | null, goodUp = true) => v === null ? '' : ` (${v > 0 ? '▲' : v < 0 ? '▼' : '•'} ${Math.abs(v)}%${v !== 0 ? ((v > 0) === goodUp ? ', better' : ', worse') : ''})`
  const lines = [
    `Kosh report · ${label} · ${rangeLabel(r.range)}${r.complete ? '' : ` (so far: ${r.daysCovered} days)`}`, `Compared with ${rangeLabel(r.previous)}.`, '',
    `Income ${rs(s.income)}${ch(r.incomeChange)}`, `Spent ${rs(s.netExpense)} after ${rs(s.refunds)} refunds${ch(r.expenseChange, false)}`,
    `Saved ${rs(s.netSavings)}` + (s.savingsRate !== null ? ` · savings rate ${s.savingsRate}%` + (r.savingsRateChange !== null ? ` (${r.savingsRateChange >= 0 ? '+' : ''}${r.savingsRateChange} pts)` : '') : ''),
    `Invested & premiums ${rs(s.invested)} · transfers between own accounts ${rs(s.transfers)} (not spending)`, `Recurring commitments ${rs(r.recurringMonthly)} a month`,
  ]
  if (r.categories.length) { lines.push('', 'Where the money went:'); r.categories.forEach(c => lines.push(`• ${cats.get(c.categoryId)?.name ?? c.categoryId} ${rs(c.amount)}` + (c.change !== null ? ` (${c.change > 0 ? '+' : ''}${c.change}%)` : c.previous === 0 ? ' (new)' : ''))) }
  if (r.topMerchants.length) lines.push('Top merchants: ' + r.topMerchants.map(([m, v]) => `${m} ${rs(v)}`).join(', '))
  const notes = [r.coverage.archivedMonths ? `${r.coverage.archivedMonths} archived month(s) as totals only` : '', r.coverage.pendingCount ? `${r.coverage.pendingCount} item(s) worth ${rs(r.coverage.pendingAmount)} still waiting for review, not counted` : '',
    r.coverage.uncategorised ? `${r.coverage.uncategorised} saved item(s) without a category` : ''].filter(Boolean)
  lines.push('', 'Coverage: ' + (notes.length ? notes.join('; ') + '.' : 'all saved transactions in the period are included.'))
  return lines.join('\n')
}
export function SummaryReport() {
  const db = useDb(); const { hide } = useHide()
  const [k, setK] = useState<G.ReportKind>('LAST_MONTH')
  const today = istDate(Date.now()); const T = analyticsTxns(db)
  const r = G.buildReport(T, analyticsCats(db), G.reportRange(k, today), today, analyticsArchives(db), analyticsRules(db), avgMonthlyIncome(T, today))
  const text = reportText(db, r, KINDS.find(x => x[0] === k)![1])
  return <Card title="Summary report" actions={<><button onClick={() => navigator.clipboard?.writeText(text)}>Copy</button><button onClick={() => print()}>Print</button></>}>
    <div className="chips">{KINDS.map(([id, l]) => <button key={id} className={'chip' + (id === k ? ' on' : '')} onClick={() => setK(id)}>{l}</button>)}</div>
    <pre className="report">{hideAmounts(text, hide)}</pre>
  </Card>
}
