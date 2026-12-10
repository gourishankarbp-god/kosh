// Kosh 2.0 release 2 (1.3.0) panels for the web: health score, cash flow & forecast, cards, recurring,
// essential/discretionary, data quality, and the settings shared with the phone. Figures come from analytics.ts.
import { useState, type ReactNode } from 'react'
import { useDb, useHide } from './app'
import * as A from './analytics'
import { categories, money, type Account } from './logic'
import { PREF, prefNum, prefs, saveCardProfile, setPref, setSpendClass, spendClassesMap, cardProfiles } from './metrics'
import { Bar, Card, Field, Modal } from './pages/ui'

const HIDDEN = '₹ ••••'
export function useAmt() { const { hide } = useHide(); return (p: number) => hide ? HIDDEN : money(p, { paise: false }) }
const Metric = ({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) =>
  <div className="metric"><div><span>{label}</span>{sub && <small className="muted">{sub}</small>}</div><b className={tone}>{value}</b></div>
const fmt = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const NAMES: Record<string, string> = { savings: 'Savings rate', budgets: 'Budget adherence', emergency: 'Emergency money', debt: 'Card use', recurring: 'Recurring burden', stability: 'Spending stability' }
const band = (s: number) => s >= 70 ? ['Healthy', 'pos'] : s >= 45 ? ['Fair', 'warntext'] : ['Needs attention', 'err']

export function HealthPanel({ h, onSettings }: { h: A.Health; onSettings?: () => void }) {
  return <Card title="Financial health" actions={onSettings && <button className="link" onClick={onSettings}>Insight settings</button>}>
    {h.score === null ? <p>Not enough information yet for a fair score. Add the items below and it appears.</p>
      : <div className="score"><b className={band(h.score)[1]}>{h.score}</b><span>/ 100 · {band(h.score)[0]}</span></div>}
    {h.components.map(c => <div key={c.key} className="band"><div className="kv"><span>{NAMES[c.key]} · {c.weight}%</span><span>{c.score === null ? 'missing' : c.score + '/100'}</span></div>
      {c.score !== null && <Bar pct={c.score} ok />}<small className="muted">{c.detail}</small></div>)}
    <p className="muted">Weights are Kosh's design choices, not a financial standard. Only components with data count ({h.coveredWeight}% of the weight).</p>
  </Card>
}
export function HealthSummary({ h }: { h: A.Health }) {
  const weakest = h.components.filter(c => c.score !== null).sort((a, b) => (a.score! - b.score!))[0]
  const missing = h.components.filter(c => c.score === null).length
  return <Card title="Financial health" actions={<a href="#/insights">Details →</a>}>
    {h.score === null ? <p>Add budgets, card limits or an emergency-fund goal to get a score.</p> : <div className="score"><b className={band(h.score)[1]}>{h.score}</b><span>/ 100 · {band(h.score)[0]}</span></div>}
    {weakest && <p className="muted">Weakest: {weakest.detail}</p>}
    {missing > 0 && <p className="muted">{missing} part{missing === 1 ? '' : 's'} missing data.</p>}
  </Card>
}

export function CashFlowPanel({ months, f, moves }: { months: A.MonthFlow[]; f: A.Forecast; moves: A.CashMoves }) {
  const amt = useAmt(); const neg = months.filter(m => m.net < 0)
  const mx = Math.max(1, ...months.map(m => Math.abs(m.net)))
  return <Card title="Cash flow">
    {months.length > 1 && <><div className="bars" role="img" aria-label={months.map(m => `${m.month}: ${money(m.net, { paise: false })}`).join(', ')}>
      {months.map(m => <div key={m.month} className="bcol" tabIndex={0} title={`${m.month}: ${money(m.net, { paise: false })}`}><i className={m.net < 0 ? 'neg' : ''} style={{ height: Math.abs(m.net) * 100 / mx + '%' }} /><small>{m.month.slice(5)}</small></div>)}</div>
      <p className="muted">Net = income + refunds − spending − investments. {months.length - neg.length} positive, {neg.length} negative month{neg.length === 1 ? '' : 's'}{neg.length ? ' (red)' : ''}.</p></>}
    <Metric label="Cash withdrawn" value={amt(moves.withdrawn)} sub="Bank → cash, not spending" />
    <Metric label="Spent in cash" value={amt(moves.spent)} />
    {moves.deposited > 0 && <Metric label="Cash deposited" value={amt(moves.deposited)} />}
    <h4>Next 30 days (estimate)</h4>
    <Metric label="Available now" value={amt(f.start)} />
    <Metric label="Known payments" value={'−' + amt(f.knownOut)} sub={`${f.events.filter(e => !e.income).length} recurring payments, premiums and card dues`} />
    <Metric label="Everyday spending" value={'−' + amt(f.variable)} sub={`${amt(f.dailyVariable)} a day, from the last 90 days`} />
    <Metric label="Expected income" value={'+' + amt(f.expectedIn)} sub="Recurring income you set up — not confirmed" />
    <Metric label="In 30 days, without that income" value={amt(f.endWithoutIncome)} tone={f.endWithoutIncome < 0 ? 'err' : ''} />
    <Metric label="In 30 days, with it" value={amt(f.endWithIncome)} />
    {f.lowest < 0 && <p className="err small">Money may run short around {fmt(f.lowestDate)} ({amt(f.lowest)}).</p>}
    {f.events.slice(0, 6).map((e, i) => <Metric key={i} label={`${fmt(e.date)} · ${e.label}`} value={(e.income ? '+' : '−') + amt(e.amountPaise)} />)}
    <p className="muted">Credit limits are never counted as money.</p>
  </Card>
}

export function CardsPanel({ reports, total }: { reports: { a: Account; r: A.CardReport }[]; total: ReturnType<typeof A.cardsUtilisation> }) {
  const amt = useAmt(); const [edit, setEdit] = useState<Account | null>(null)
  if (!reports.length) return null
  return <Card title="Credit cards" actions={<a href="#/accounts">Accounts →</a>}>
    {total.utilisation !== null ? <><Metric label="Overall use of limits" value={total.utilisation + '%'} sub={`${amt(total.outstanding)} of ${amt(total.limit)}${total.withoutLimit ? ` · ${total.withoutLimit} card(s) without a limit left out` : ''}`} /><Bar pct={total.utilisation} /></>
      : <p>Add each card's credit limit to see how much of it you use.</p>}
    {reports.map(({ a, r }) => <div key={a.uid} className="cardblock">
      <div className="kv"><b>{a.name}</b><button className="link" onClick={() => setEdit(a)}>Card details</button></div>
      <Metric label="Owed now (from transactions)" value={amt(r.outstanding)} />
      {r.limit !== null && <Metric label="Limit · available" value={`${amt(r.limit)} · ${amt(r.available ?? 0)}`} sub={`${r.utilisation}% used`} />}
      <Metric label="Spent this period" value={amt(r.spend)} sub={`Bill payments ${amt(r.payments)} are transfers, not spending`} />
      {r.fees + r.interest > 0 && <Metric label="Fees and interest" value={amt(r.fees + r.interest)} tone="err" />}
      {r.totalDue !== null && <Metric label="Statement: total due" value={amt(r.totalDue)} sub={r.minDue !== null ? `Minimum due ${amt(r.minDue)} — paying only this costs interest` : undefined} />}
      {r.dueDate && <Metric label="Due date" value={fmt(r.dueDate)} tone={r.dueSoon ? 'warntext' : ''} sub={r.daysToDue !== null ? (r.daysToDue < 0 ? `${-r.daysToDue} days ago` : r.daysToDue === 0 ? 'today' : `in ${r.daysToDue} days`) : undefined} />}
    </div>)}
    {edit && <CardDetails a={edit} onClose={() => setEdit(null)} />}
  </Card>
}

/** Limit and the latest statement, as printed on it. Nothing here is guessed. */
export function CardDetails({ a, onClose }: { a: Account; onClose: () => void }) {
  const db = useDb(); const cur = cardProfiles(db).get(a.uid)
  const r = (p?: number | null) => p ? String(p / 100) : ''
  const [x, setX] = useState({ limit: r(cur?.creditLimitPaise), stmtDate: cur?.statementDate ?? '', stmt: r(cur?.statementBalancePaise), total: r(cur?.totalDuePaise), min: r(cur?.minDuePaise), due: cur?.dueDate ?? '' })
  const p = (s: string) => { const v = Math.round(Number(s.replace(/[,₹\s]/g, '')) * 100); return s.trim() && isFinite(v) && v > 0 ? v : null }
  const save = () => {
    saveCardProfile(db, a.uid, { creditLimitPaise: p(x.limit), statementDate: x.stmtDate || null, statementBalancePaise: p(x.stmt), totalDuePaise: p(x.total), minDuePaise: p(x.min),
      dueDate: x.due || null, statementDay: x.stmtDate ? Number(x.stmtDate.slice(8)) : null, dueDay: x.due ? Number(x.due.slice(8)) : null })
    onClose()
  }
  return <Modal title={`Card details · ${a.name}`} onClose={onClose}>
    <p className="muted">Copy these from your card app or statement. Leave anything you don't know empty — Kosh never guesses them.</p>
    <div className="grid2">
      <Field label="Credit limit (₹)"><input inputMode="decimal" value={x.limit} onChange={e => setX({ ...x, limit: e.target.value })} /></Field>
      <Field label="Statement date"><input type="date" value={x.stmtDate} onChange={e => setX({ ...x, stmtDate: e.target.value })} /></Field>
      <Field label="Statement balance (₹)"><input inputMode="decimal" value={x.stmt} onChange={e => setX({ ...x, stmt: e.target.value })} /></Field>
      <Field label="Total amount due (₹)"><input inputMode="decimal" value={x.total} onChange={e => setX({ ...x, total: e.target.value })} /></Field>
      <Field label="Minimum amount due (₹)"><input inputMode="decimal" value={x.min} onChange={e => setX({ ...x, min: e.target.value })} /></Field>
      <Field label="Payment due date"><input type="date" value={x.due} onChange={e => setX({ ...x, due: e.target.value })} /></Field>
    </div>
    <footer><span className="grow" /><button className="primary" onClick={save}>Save</button></footer>
  </Modal>
}

export function RecurringPanel({ r, names, candidates }: { r: A.RecurringReport; names: Map<string, string>; candidates: A.Candidate[] }) {
  const amt = useAmt()
  return <Card title="Recurring payments & subscriptions" actions={<a href="#/recurring">Recurring →</a>}>
    <Metric label="Committed each month" value={amt(r.monthlyExpense)} sub={`${r.activeCount} active rules · monthly equivalent`} />
    <Metric label="Committed each year" value={amt(r.annualExpense)} />
    {r.burden !== null && <Metric label="Share of income" value={r.burden + '%'} sub="Recurring burden (recurring ÷ average monthly income)" />}
    {r.changes.map(c => <Metric key={c.ruleId} label={`${names.get(c.ruleId) ?? 'A payment'} changed`} value={(c.pct > 0 ? '+' : '') + c.pct + '%'} tone={c.pct > 0 ? 'err' : 'pos'} sub={`Set at ${amt(c.expected)}, last paid ${amt(c.last)}`} />)}
    {candidates.length > 0 && <><p className="small">Repeats most months — add it under Recurring if it is a regular payment:</p>
      {candidates.slice(0, 4).map(c => <Metric key={c.merchant} label={c.merchant} value={amt(c.typical)} sub={`${c.months} of the last 6 months · last ${fmt(c.lastDate)}${c.possibleDuplicate ? ' · charged twice in one month, check for a duplicate' : ''}`} />)}</>}
  </Card>
}

export function ClassesPanel({ c }: { c: ReturnType<typeof A.spendClasses> }) {
  const amt = useAmt(); const [open, setOpen] = useState(false); const total = Math.max(1, c.essential + c.discretionary + c.unclassified)
  return <Card title="Essential vs discretionary" actions={<button className="link" onClick={() => setOpen(true)}>Classify categories</button>}>
    <Metric label="Essential" value={amt(c.essential)} sub={`${A.percent(c.essential, total)}% · needs such as rent, groceries, bills`} />
    <Metric label="Discretionary" value={amt(c.discretionary)} sub={`${A.percent(c.discretionary, total)}% · wants you can adjust`} />
    {c.unclassified > 0 && <Metric label="Not classified yet" value={amt(c.unclassified)} />}
    {open && <ClassifyModal onClose={() => setOpen(false)} />}
  </Card>
}
function ClassifyModal({ onClose }: { onClose: () => void }) {
  const db = useDb(); const cls = spendClassesMap(db)
  const tops = [...categories(db).values()].filter(c => c.kind === 'EXPENSE' && !c.parentId && !c.hidden).sort((a, b) => a.sortOrder - b.sortOrder)
  return <Modal title="Essential or discretionary?" onClose={onClose}>
    <p className="muted">Set it for a main category; its subcategories follow unless you set them too. Shared with your phone.</p>
    {tops.map(c => <div key={c.id} className="kv"><span>{c.name}</span><span className="chips">{([['ESSENTIAL', 'Essential'], ['DISCRETIONARY', 'Discretionary'], [null, 'Not set']] as [string | null, string][]).map(([v, l]) =>
      <button key={l} className={'chip' + (cls.get(c.id) === (v ?? undefined) ? ' on' : '')} onClick={() => setSpendClass(db, c.id, v)}>{l}</button>)}</span></div>)}
    <footer><span className="grow" /><button className="primary" onClick={onClose}>Done</button></footer>
  </Modal>
}

export function QualityPanel({ q }: { q: A.Quality }) {
  const names: Record<string, string> = { SMS: 'Bank SMS', NOTIFICATION: 'App alerts', MANUAL: 'Typed in', IMPORT: 'Statements', SHARED: 'Shared text' }
  const auto = q.confidence.high + q.confidence.check + q.confidence.low; const waiting = q.pending + q.review + q.duplicates
  return <Card title="Data quality" actions={waiting > 0 && <a href="#/review">Review now →</a>}>
    <p className="small">{q.bySource.map(([s, n]) => `${names[s] ?? s} ${n}`).join(' · ')}</p>
    {auto > 0 && <Metric label="Automatic captures" value={auto} sub={`${q.confidence.high} sure (95%+) · ${q.confidence.check} to check · ${q.confidence.low} unsure`} />}
    <Metric label="Waiting for you" value={waiting} sub={`${q.pending} check · ${q.review} review · ${q.duplicates} possible duplicates`} />
    {q.uncategorised > 0 && <Metric label="Saved without a category" value={q.uncategorised} />}
    {q.unknownMerchant > 0 && <Metric label="Saved without a merchant" value={q.unknownMerchant} />}
    {q.unmatchedRefunds > 0 && <Metric label="Refunds not linked to a purchase" value={q.unmatchedRefunds} />}
    {q.missingAccount > 0 && <Metric label="Saved without an account" value={q.missingAccount} />}
  </Card>
}

export function InsightSettings({ onClose }: { onClose: () => void }) {
  const db = useDb(); const p = prefs(db)
  const r = (v: number | null) => v ? String(v / 100) : ''
  const [x, setX] = useState({ essential: r(prefNum(p, PREF.ESSENTIAL_MONTHLY)), small: r(prefNum(p, PREF.SMALL_TICKET) ?? A.DEFAULT_SMALL_TICKET_PAISE), ns: String(prefNum(p, PREF.NIGHT_START) ?? A.DEFAULT_NIGHT_START), ne: String(prefNum(p, PREF.NIGHT_END) ?? A.DEFAULT_NIGHT_END) })
  const paise = (s: string) => { const v = Math.round(Number(s.replace(/[,₹\s]/g, '')) * 100); return s.trim() && isFinite(v) && v > 0 ? String(v) : null }
  const hour = (s: string) => { const v = Number(s); return s.trim() !== '' && Number.isInteger(v) && v >= 0 && v <= 23 ? String(v) : null }
  return <Modal title="Insight settings" onClose={onClose}>
    <p className="muted">Shared with your phone through sync.</p>
    <Field label="Essential spending per month (₹)"><input inputMode="decimal" value={x.essential} onChange={e => setX({ ...x, essential: e.target.value })} /></Field>
    <small className="muted">Needed for the emergency-money part of the health score, together with an Emergency fund goal.</small>
    <Field label="Small purchase: under (₹)"><input inputMode="decimal" value={x.small} onChange={e => setX({ ...x, small: e.target.value })} /></Field>
    <div className="grid2"><Field label="Night from (hour, 0–23)"><input inputMode="numeric" value={x.ns} onChange={e => setX({ ...x, ns: e.target.value })} /></Field>
      <Field label="until (hour)"><input inputMode="numeric" value={x.ne} onChange={e => setX({ ...x, ne: e.target.value })} /></Field></div>
    <footer><span className="grow" /><button className="primary" onClick={() => {
      setPref(db, PREF.ESSENTIAL_MONTHLY, paise(x.essential)); setPref(db, PREF.SMALL_TICKET, paise(x.small))
      setPref(db, PREF.NIGHT_START, hour(x.ns)); setPref(db, PREF.NIGHT_END, hour(x.ne)); onClose()
    }}>Save</button></footer>
  </Modal>
}

export function GoalProjection({ g }: { g: A.GoalReport }) {
  const amt = useAmt()
  return <div className="small">
    {g.monthlyPace > 0 ? <p className="muted">Recent pace {amt(g.monthlyPace)} a month{g.projectedDate && <> → reached around {new Date(g.projectedDate + 'T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })}</>}</p>
      : g.remaining > 0 ? <p className="muted">No money added in the last 3 months, so no completion date yet.</p> : null}
    {g.requiredMonthly !== null && g.requiredMonthly > 0 && <p className="muted">Needed: {amt(g.requiredMonthly)} a month to reach it by the target date.</p>}
    {g.onTrack !== null && <p className={g.onTrack ? 'pos' : 'warntext'}>{g.onTrack ? 'On track for the target date' : 'Behind the target date at this pace'}</p>}
  </div>
}
