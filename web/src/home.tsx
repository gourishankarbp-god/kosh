// Kosh 2.0 Home and Insights (web). Same figures as the phone: all numbers come from analytics.ts.
import { useState, type ReactNode } from 'react'
import { useDb, useHide } from './app'
import * as A from './analytics'
import { addMonths, categories, compact, greeting, istDate, money, monthTotals, REVIEW_STATUSES, thisMonth, txns, type Txn } from './logic'
import { analyticsArchives, analyticsBudgets, analyticsCats, analyticsRules, analyticsTxns, avgMonthlyIncome, behaviourOptions, cardDueEvents, cardInputs, dueLabel, health, liquidityOf, PERIODS, periodRange, prefs, rangeLabel, schedules, spendClassesMap, upcoming, type Period } from './metrics'
import { CardsPanel, CashFlowPanel, ClassesPanel, HealthPanel, HealthSummary, InsightSettings, QualityPanel, RecurringPanel } from './intel'
import { cashAccount } from './logic'
import { loanList } from './loans'
import { Bar, Card, Empty, Page, TxnTable } from './pages/ui'
import { TxnEditor } from './pages/editor'
import { ArrangeHome, SpendHeatmap, useHomeLayout } from './plan15'

const HIDDEN = '₹ ••••'
/** Amount formatter that honours the privacy toggle. */
function useAmt() { const { hide } = useHide(); return (p: number) => hide ? HIDDEN : money(p, { paise: false }) }

// ------------------------------------------------------------------ period selector (shared preference with Insights)
function usePeriod(): [A.DateRange, Period, (p: Period, c?: A.DateRange | null) => void, A.DateRange | null] {
  const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d } catch { return d } }
  const [p, setP] = useState<Period>(read('kosh.period', 'THIS_MONTH'))
  const [custom, setCustom] = useState<A.DateRange | null>(read('kosh.periodCustom', null))
  const set = (np: Period, c?: A.DateRange | null) => {
    setP(np); try { localStorage.setItem('kosh.period', JSON.stringify(np)) } catch { /* private mode */ }
    if (c !== undefined) { setCustom(c); try { localStorage.setItem('kosh.periodCustom', JSON.stringify(c)) } catch { /* ignore */ } }
  }
  return [periodRange(p, istDate(Date.now()), custom), p, set, custom]
}
function PeriodBar({ p, set, custom, range, note }: { p: Period; set: (p: Period, c?: A.DateRange | null) => void; custom: A.DateRange | null; range: A.DateRange; note?: ReactNode }) {
  const [from, setFrom] = useState(custom?.start ?? range.start); const [to, setTo] = useState(custom?.end ?? range.end)
  return <div className="periodbar">
    <div className="chips" role="group" aria-label="Period">{PERIODS.map(([k, label]) => <button key={k} className={'chip' + (k === p ? ' on' : '')} aria-pressed={k === p} onClick={() => set(k)}>{label}</button>)}</div>
    {p === 'CUSTOM' && <div className="row"><input type="date" value={from} onChange={e => setFrom(e.target.value)} aria-label="From" /><span>to</span><input type="date" value={to} onChange={e => setTo(e.target.value)} aria-label="To" />
      <button disabled={!from || !to || to < from} onClick={() => set('CUSTOM', { start: from, end: to })}>Apply</button></div>}
    <p className="muted">{rangeLabel(range)}{note}</p>
  </div>
}

/** "▲ 12% vs before" with colour and words; up is good unless goodWhenUp is false. */
function Change({ v, goodWhenUp = true }: { v: number | null; goodWhenUp?: boolean }) {
  if (v === null) return null
  const good = v === 0 ? null : (v > 0) === goodWhenUp
  return <small className={'chg ' + (good === null ? '' : good ? 'good' : 'bad')} title="Compared with the same days of the previous period">{v > 0 ? '▲' : v < 0 ? '▼' : '•'} {Math.abs(v)}% vs before</small>
}
function Kpi({ label, value, tone, change, goodWhenUp, sub, href }: { label: string; value: string; tone?: string; change?: number | null; goodWhenUp?: boolean; sub?: ReactNode; href?: string }) {
  const body = <><span>{label}</span><b>{value}</b>{change !== undefined && <Change v={change} goodWhenUp={goodWhenUp} />}{sub && <small className="muted">{sub}</small>}</>
  return href ? <a className={'stat link-card ' + (tone ?? '')} href={href}>{body}</a> : <div className={'stat ' + (tone ?? '')}>{body}</div>
}
const Metric = ({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string }) =>
  <div className="metric"><div><span>{label}</span>{sub && <small className="muted">{sub}</small>}</div><b className={tone}>{value}</b></div>

/** Simple accessible bar chart: exact values on hover/focus and in the label. */
function Bars({ data, fmt, tone }: { data: [string, number][]; fmt: (v: number) => string; tone?: string }) {
  const max = Math.max(1, ...data.map(d => d[1]))
  return <div className="bars" role="img" aria-label={data.map(d => `${d[0]} ${fmt(d[1])}`).join(', ')}>
    {data.map(([k, v]) => <div key={k} className="bcol" tabIndex={0} title={`${k}: ${fmt(v)}`}><i className={tone} style={{ height: (v * 100 / max) + '%' }} /><small>{k}</small></div>)}
  </div>
}

// ====================================================================== Home
export function Home() {
  const db = useDb(); const amt = useAmt(); const { hide, toggle } = useHide(); const cats = categories(db)
  const [range, p, setP, custom] = usePeriod()
  const today = istDate(Date.now())
  const T = analyticsTxns(db); const C = analyticsCats(db); const AR = analyticsArchives(db)
  const cut: A.DateRange = { start: range.start, end: today < range.end ? today : range.end }
  const prevR = A.comparablePrevious(cut)
  const s = A.summary(T, range, AR), sc = A.summary(T, cut, AR), sp = A.summary(T, prevR, AR)
  const top = A.byTopCategory(T, C, range); const maxTop = top[0]?.[1] ?? 1
  const liq = liquidityOf(db)
  const review = txns(db).filter(t => REVIEW_STATUSES.includes(t.status)).length
  const recent = txns(db).filter(t => t.status !== 'REJECTED').sort((a, b) => b.dateMillis - a.dateMillis).slice(0, 6) as Txn[]
  const ym = thisMonth(); const monthR: A.DateRange = { start: ym + '-01', end: A.addDays(addMonths(ym, 1) + '-01', -1) }
  const bRows = analyticsBudgets(db); const bs = A.budgetSummary(bRows, monthR, today)
  const due = upcoming(db, 14, today)
  const finds = A.findings(T, C, range, today)
  const goals = db.rows('savings_goals').filter(g => !g.archived); const contrib = db.rows('goal_contributions')
  const openLoans = loanList(db).filter(l => !l.closed)
  const owedToMe = openLoans.filter(l => l.kind === 'LENT').reduce((a, l) => a + Math.max(0, l.pending), 0)
  const iOwe = openLoans.filter(l => l.kind === 'BORROWED').reduce((a, l) => a + Math.max(0, l.pending), 0)
  const trend = Array.from({ length: 6 }, (_, i) => addMonths(ym, i - 5)).map(m => { const t = monthTotals(db, m); return { m, inc: t.income, exp: Math.max(0, t.expense - t.refunds) } })
  const name = localStorage.getItem('kosh.name')
  const [adding, setAdding] = useState(false)
  const catName = (id: string) => cats.get(id)?.name ?? id
  const [layout, setLayout] = useHomeLayout(); const [arranging, setArranging] = useState(false)
  const widget = (id: string): ReactNode => {
    switch (id) {
      case 'liquidity': return <><a className="hero" href="#/accounts">
      <span>Available money</span><b>{amt(liq.available)}</b>
      <small>Banks {amt(liq.bank)} · Cash {amt(liq.cash)}{liq.wallet ? ` · Wallets ${amt(liq.wallet)}` : ''}</small>
      {liq.cardOutstanding !== 0 && <small>Credit cards owed {amt(liq.cardOutstanding)} (shown separately, not subtracted)</small>}
    </a></>
      case 'kpis': return <><div className="stats">
      <Kpi label="Income" value={amt(s.income)} tone="pos" change={A.changePercent(sc.income, sp.income)} href="#/insights" />
      <Kpi label="Expenses" value={amt(s.netExpense)} tone="neg" change={A.changePercent(sc.netExpense, sp.netExpense)} goodWhenUp={false} href="#/insights"
        sub={s.refunds > 0 ? `after ${amt(s.refunds)} refunds` : undefined} />
      <Kpi label="Net savings" value={amt(s.netSavings)} href="#/insights"
        sub={s.savingsRate === null ? 'No income in this period' : `${s.savingsRate}% savings rate${sp.savingsRate !== null && sc.savingsRate !== null ? ` · ${pts(sc.savingsRate - sp.savingsRate)}` : ''}`} />
      <Kpi label="Invested & premiums" value={amt(s.invested)} tone="inv" sub="Not counted as spending" href="#/policies" />
    </div></>
      case 'health': return <><HealthSummary h={health(db, T, s.savingsRate, A.behaviour(T, C, range, today).volatility, today)} /></>
      case 'budgets': return <><Card title={`Budgets · ${new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', timeZone: 'UTC' })}`} actions={<a href="#/budgets">Budgets →</a>}>
          {!bRows.length ? <Empty>No budgets yet. <a href="#/budgets">Set a monthly limit</a> for any category.</Empty> : <>
            <div className="kv"><b>{amt(bs.spent)} of {amt(bs.available)}</b><span className="muted">{bs.utilisation ?? 0}% used</span></div>
            <Bar pct={bs.utilisation ?? 0} />
            {bs.remaining >= 0 ? <Metric label="Left to spend" value={amt(bs.remaining)} /> : <Metric label="Over budget by" value={amt(-bs.remaining)} tone="err" />}
            {bs.safeDaily !== null && <Metric label="Safe to spend per day" value={amt(bs.safeDaily)} sub={`for the ${bs.daysLeft} day${bs.daysLeft === 1 ? '' : 's'} left, today included`} />}
            {bs.projected !== null && <Metric label="At this pace by month-end" value={amt(bs.projected)} sub="Estimate from spending so far" tone={bs.overrunLikely ? 'err' : ''} />}
            {bs.over.length > 0 && <p className="err small">Over: {bs.over.map(catName).join(', ')}</p>}
            {bs.approaching.length > 0 && <p className="warntext small">Nearly used up (80%+): {bs.approaching.map(catName).join(', ')}</p>}
          </>}
        </Card></>
      case 'upcoming': return <><Card title="Coming up · next 14 days" actions={<a href="#/recurring">Recurring →</a>}>
          {!due.length ? <Empty>Nothing due. Add rent, bills and subscriptions under Recurring & due.</Empty> : <>
            {due.slice(0, 5).map(d => <a key={d.key} className="metric plain" href={d.href}><div><span>{d.name}</span><small className={'muted' + (d.due < today ? ' err' : '')}>{dueLabel(d.due, today)}</small></div><b>{d.income ? '+' : ''}{amt(d.amountPaise)}</b></a>)}
            {due.length > 5 && <p className="muted">+{due.length - 5} more</p>}
            <p className="muted">Total going out: {amt(due.filter(d => !d.income).reduce((a, d) => a + d.amountPaise, 0))}</p></>}
        </Card></>
      case 'findings': return finds.length > 0 && <Card title="Worth knowing">
          {finds.map((f, i) => <p key={i} className="finding">{f.kind === 'CATEGORY_UP' ? `${catName(f.categoryId)} spending is up ${f.pct}%: ${amt(f.prev)} → ${amt(f.cur)}, compared with the same days of the previous period.`
            : f.kind === 'SAVINGS_RATE' ? (f.cur > f.prev ? `Your savings rate improved from ${f.prev}% to ${f.cur}%.` : `Your savings rate fell from ${f.prev}% to ${f.cur}%.`)
            : `Small purchases under ₹200 add up to ${amt(f.cur)}, ${f.pct}% more than before (${amt(f.prev)}).`}</p>)}
          <p className="muted">Calculated in this browser from saved transactions ({rangeLabel(range)}). Items waiting for review are not counted.</p>
        </Card>
      case 'categories': return <><Card title="Where the money went" actions={<a href="#/insights">Insights →</a>}>{top.length ? top.slice(0, 8).map(([c, v]) =>
          <a key={c} className="catrow plain" href="#/insights"><span>{catName(c)}</span><Bar pct={v * 100 / maxTop} ok /><b>{hide ? HIDDEN : compact(v)}</b></a>) : <Empty>No spending in this period.</Empty>}
          {top.length > 0 && <p className="muted">Before refunds.</p>}</Card></>
      case 'trend': return <><Card title="Income vs expenses · last 6 months">
          <div className="pairs" role="img" aria-label={trend.map(t => `${t.m}: income ${money(t.inc, { paise: false })}, expenses ${money(t.exp, { paise: false })}`).join('; ')}>
            {trend.map(t => { const mx = Math.max(1, ...trend.map(x => Math.max(x.inc, x.exp))); return <div key={t.m} className="pair" title={`${t.m}: in ${money(t.inc, { paise: false })} · out ${money(t.exp, { paise: false })}`}>
              <div className="pbars"><i className="in" style={{ height: t.inc * 100 / mx + '%' }} /><i className="out" style={{ height: t.exp * 100 / mx + '%' }} /></div>
              <small>{new Date(t.m + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })}</small></div> })}
          </div>
          <p className="muted legend"><i className="dot in" /> Income <i className="dot out" /> Expenses</p>
        </Card></>
      case 'recent': return <><Card title="Recent" actions={<a href="#/txns">All activity →</a>}><TxnTable list={recent} /></Card></>
      case 'goals': return goals.length > 0 && <Card title="Goals" actions={<a href="#/goals">Goals →</a>}>{goals.slice(0, 3).map(g => {
          const saved = contrib.filter(c => c.goalId === g.uid).reduce((a, c) => a + c.amountPaise, 0); const pct = A.percent(saved, g.targetPaise) ?? 0
          return <div key={g.uid} className="goalrow"><div className="kv"><span>{g.name}</span><small>{amt(saved)} of {amt(g.targetPaise)} · {pct}%</small></div><Bar pct={pct} ok /></div> })}</Card>
      case 'loans': return openLoans.length > 0 && <Card title="Lent & borrowed" actions={<a href="#/loans">Loans →</a>}>
          {owedToMe > 0 && <Metric label={`Owed to you (${openLoans.filter(l => l.kind === 'LENT' && l.pending > 0).length})`} value={amt(owedToMe)} />}
          {iOwe > 0 && <Metric label={`You owe (${openLoans.filter(l => l.kind === 'BORROWED' && l.pending > 0).length})`} value={amt(iOwe)} />}
          <p className="muted">Not counted in available money.</p>
        </Card>
      default: return null
    }
  }

  return <Page title={`${greeting()}${name ? ', ' + name : ''}`} actions={<>
    <button onClick={toggle} aria-pressed={hide} title={hide ? 'Show amounts' : 'Hide amounts'}>{hide ? '🙈 Amounts hidden' : '👁 Hide amounts'}</button>
    <button className="primary" onClick={() => setAdding(true)}>+ Add transaction</button></>}>
    <p className="muted sub">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}</p>
    <PeriodBar p={p} set={setP} custom={custom} range={range} note={s.archivedMonths > 0 && ` · includes ${s.archivedMonths} archived month(s), totals only`} />

    {review > 0 && <a className="banner warnbox" href="#/review">{review} transaction{review === 1 ? '' : 's'} waiting for your review →</a>}

    <div className="widgets">{layout.filter(w => w.visible).map(w => {
      const el = widget(w.id)
      return el ? <div key={w.id} className={'widget' + (w.id === 'liquidity' || w.id === 'kpis' ? ' wide' : '')}>{el}</div> : null
    })}</div>
    <p className="center"><button className="link" onClick={() => setArranging(true)}>Arrange Home</button></p>
    {arranging && <ArrangeHome layout={layout} set={setLayout} onClose={() => setArranging(false)} />}
    {adding && <TxnEditor onClose={() => setAdding(false)} />}
  </Page>
}
const pts = (d: number) => d > 0 ? `▲ ${d} pts` : d < 0 ? `▼ ${-d} pts` : 'same as before'

// ====================================================================== Insights
export function Insights() {
  const db = useDb(); const amt = useAmt(); const { hide } = useHide(); const cats = categories(db)
  const [range, p, setP, custom] = usePeriod()
  const today = istDate(Date.now())
  const T = analyticsTxns(db); const C = analyticsCats(db); const AR = analyticsArchives(db)
  const cut: A.DateRange = { start: range.start, end: today < range.end ? today : range.end }
  const prevR = A.comparablePrevious(cut)
  const s = A.summary(T, range, AR), sc = A.summary(T, cut, AR), sp = A.summary(T, prevR, AR)
  const P = prefs(db); const bo = behaviourOptions(P)
  const b = A.behaviour(T, C, range, today, bo)
  const daily = A.dailySpend(T, range, today)
  const [settings, setSettings] = useState(false)
  const H = health(db, T, s.savingsRate, b.volatility, today)
  const cardR = cardInputs(db).map(x => ({ a: x.a, r: A.cardReport(x.c, T, C, range, today) }))
  const rules = analyticsRules(db)
  const recurringR = A.recurringReport(rules, T, avgMonthlyIncome(T, today))
  const known = new Set(rules.flatMap(r => [r.name.toLowerCase(), ...(r.merchant ? [r.merchant.toLowerCase()] : [])]))
  const candidates = A.recurringCandidates(T, today, known)
  const flowMonths: string[] = []; for (let m = range.start.slice(0, 7); m <= (range.end < today ? range.end : today).slice(0, 7); m = addMonths(m, 1)) flowMonths.push(m)
  const fc = A.forecast(liquidityOf(db).available, today, schedules(db, today), cardDueEvents(db), T, C)
  const ytd = A.summary(T, { start: A.fyRange(today).start, end: today }, AR)
  const catName = (id: string) => cats.get(id)?.name ?? id
  const ym = thisMonth(); const monthR: A.DateRange = { start: ym + '-01', end: A.addDays(addMonths(ym, 1) + '-01', -1) }
  const showBudget = range.start <= today && range.end >= today
  const bRows = analyticsBudgets(db); const g = A.budgetSummary(bRows, monthR, today)
  const step = Math.max(1, Math.ceil(daily.length / 31))
  const dailyBars: [string, number][] = []
  for (let i = 0; i < daily.length; i += step) { const chunk = daily.slice(i, i + step); dailyBars.push([chunk[0][0].slice(8) + (step > 1 ? '/' + chunk[0][0].slice(5, 7) : ''), chunk.reduce((a, d) => a + d[1], 0)]) }
  const total = Math.max(1, b.weekday.total + b.weekend.total)
  const fmtBar = (v: number) => hide ? HIDDEN : money(v, { paise: false })

  return <Page title="Insights">
    <PeriodBar p={p} set={setP} custom={custom} range={range} note={<> · compared with {rangeLabel(prevR)}{s.archivedMonths > 0 && ` · ${s.archivedMonths} archived month(s) add their totals; patterns use the last 12 months only`}</>} />
    <div className="stats">
      <Kpi label="Income" value={amt(s.income)} tone="pos" change={A.changePercent(sc.income, sp.income)} />
      <Kpi label="Net expenses" value={amt(s.netExpense)} tone="neg" change={A.changePercent(sc.netExpense, sp.netExpense)} goodWhenUp={false} />
      <Kpi label="Net savings" value={amt(s.netSavings)} />
      <Kpi label="Savings rate" value={s.savingsRate === null ? 'N/A' : s.savingsRate + '%'} sub={s.savingsRate === null ? 'No income in this period' : sp.savingsRate !== null ? `was ${sp.savingsRate}% before` : undefined} />
    </div>
    <HealthPanel h={H} onSettings={() => setSettings(true)} />
    <div className="cols">
      <div>
        <Card title="Spending patterns">{b.count === 0 ? <Empty>No saved expenses in this period yet.</Empty> : <>
          <Metric label="Daily average" value={amt(b.dailyAverage)} sub={`Net spending over ${b.days} calendar day${b.days === 1 ? '' : 's'}`} />
          <Metric label="Weekly average" value={amt(b.weeklyAverage)} />
          <Metric label="Transactions" value={b.count} />
          {b.averageValue !== null && <Metric label="Average transaction" value={amt(b.averageValue)} />}
          {b.medianValue !== null && <Metric label="Typical (median) transaction" value={amt(b.medianValue)} sub="Less affected by one-off large payments" />}
          {b.largest && <Metric label="Largest" value={amt(b.largest.amountPaise)} sub={b.largest.merchant ?? undefined} />}
          {b.volatility !== null && <Metric label="Day-to-day variation" value={b.volatility + '%'} sub="How uneven daily spending is (lower = steadier)" />}
          {dailyBars.length > 1 && <><Bars data={dailyBars} fmt={fmtBar} /><p className="muted">{step > 1 ? `Spending per ${step} days` : 'Spending per day'} · hover a bar for the exact amount</p></>}
        </>}</Card>
        <SpendHeatmap T={T} initialMonth={(today < range.end ? today : range.end).slice(0, 7)} today={today} />
        {b.count > 0 && <Card title="When you spend">
          <Metric label="Weekdays" value={amt(b.weekday.total)} sub={`${b.weekday.count} payments · ${A.percent(b.weekday.total, total)}%`} />
          <Metric label="Weekends" value={amt(b.weekend.total)} sub={`${b.weekend.count} payments · ${A.percent(b.weekend.total, total)}%`} />
          {([['Morning (5 am–12)', b.bands.morning], ['Afternoon (12–5 pm)', b.bands.afternoon], ['Evening (5–10 pm)', b.bands.evening], ['Night (10 pm–5 am)', b.bands.night]] as [string, number][]).map(([l, v]) =>
            <div key={l} className="band"><div className="kv"><span>{l}</span><span>{amt(v)} · {A.percent(v, total)}%</span></div><Bar pct={(A.percent(v, total) ?? 0)} ok /></div>)}
          <p className="muted">Timing is a pattern, not a judgement. Times come from the bank message or when the entry was saved.</p>
        </Card>}
      </div>
      <div>
        <Card title="Totals">
          <Metric label="Gross expenses" value={amt(s.grossExpense)} sub="Before refunds" />
          <Metric label="Refunds" value={amt(s.refunds)} sub={b.refundRatio !== null ? `${b.refundRatio}% of gross expenses` : undefined} />
          <Metric label="Invested & premiums" value={amt(s.invested)} sub="Shown separately, not spending" />
          <Metric label="Transfers between your accounts" value={amt(s.transfers)} sub="ATM, card bills, own accounts — not income or spending" />
          <Metric label="Saved so far this financial year" value={amt(ytd.netSavings)} sub={`FY ${A.fyRange(today).start.slice(0, 4)}-${A.fyRange(today).end.slice(2, 4)}`} />
        </Card>
        {b.count > 0 && <Card title="Small purchases & concentration">
          <Metric label={`Purchases under ${money(bo.smallTicketPaise ?? A.DEFAULT_SMALL_TICKET_PAISE, { paise: false })}`} value={amt(b.smallTicket.total)} sub={`${b.smallTicket.count} payments`} />
          {b.merchantConcentration !== null && <Metric label="Top 3 merchants" value={b.merchantConcentration + '% of spending'} sub={b.topMerchants.map(m => m[0]).join(', ')} />}
          {b.categoryConcentration !== null && <Metric label="Top 3 categories" value={b.categoryConcentration + '% of spending'} sub={b.topCategories.map(c => catName(c[0])).join(', ')} />}
          <Metric label="Fixed (categories marked fixed)" value={amt(b.fixed)} />
          <Metric label="Variable" value={amt(b.variable)} />
        </Card>}
        {showBudget && bRows.length > 0 && <Card title="Budgets this month" actions={<a href="#/budgets">Budgets →</a>}>
          <Bar pct={g.utilisation ?? 0} />
          <Metric label="Used" value={(g.utilisation ?? 0) + '%'} sub={`${amt(g.spent)} of ${amt(g.available)}`} />
          {g.safeDaily !== null && <Metric label="Safe to spend per day" value={amt(g.safeDaily)} sub={`${g.daysLeft} days left, today included`} />}
          {g.projected !== null && <Metric label="Projected month-end spend" value={amt(g.projected)} sub="Estimate at the current pace" tone={g.overrunLikely ? 'err' : ''} />}
          {g.overrunLikely && <p className="err small">At this pace, total budgeted spending may pass the limit before month-end.</p>}
          {g.adherence !== null && <Metric label="Budgets within limit" value={g.adherence + '%'} />}
        </Card>}
        {b.count > 0 && <ClassesPanel c={A.spendClasses(T, C, spendClassesMap(db), range)} />}
        <Card title="By category" actions={<a href="#/reports">Reports →</a>}>{(() => { const top = A.byTopCategory(T, C, range); const mx = top[0]?.[1] ?? 1
          return top.length ? top.map(([c, v]) => <div key={c} className="catrow"><span>{catName(c)}</span><Bar pct={v * 100 / mx} ok /><b>{hide ? HIDDEN : compact(v)}</b></div>) : <Empty>No spending.</Empty> })()}</Card>
      </div>
    </div>
    <div className="cols">
      <div>
        <CashFlowPanel months={A.cashFlowByMonth(T, flowMonths, AR)} f={fc} moves={A.cashMoves(T, cashAccount(db)?.uid ?? null, range)} />
        <QualityPanel q={A.dataQuality(T)} />
      </div>
      <div>
        <CardsPanel reports={cardR} total={A.cardsUtilisation(cardR.map(x => x.r))} />
        <RecurringPanel r={recurringR} names={new Map(rules.map(r => [r.id, r.name]))} candidates={candidates} />
      </div>
    </div>
    {settings && <InsightSettings onClose={() => setSettings(false)} />}
  </Page>
}
