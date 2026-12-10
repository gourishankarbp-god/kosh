import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useApp, useDb, go } from '../app'
import { GoalProjection } from '../intel'
import { GoalSimulator } from '../plan15'
import { goalReport } from '../analytics'
import type { LocalDb, Row } from '../db'
import { firstKeptMonth, istMonth } from '../db'
import {
  accounts, accountLabel, addMonths, balanceOf, budgetImpact, budgetStatus, byTopCategory, cashAccount, categories, categoryPath, compact, counted, csvEscape,
  downloadText, expenseLines, flows, fmtDay, fromIstDate, fyLabel, fyMonths, fyStart, greeting, inMonth, investmentHistory, istDate, METHODS, money,
  monthLabel, monthRange, upcomingBudgets, budgetStartChoices, monthTotals, moneySummary, nextDue, parseRupees, PLAN_KINDS, REVIEW_STATUSES, thisMonth, totals, txns, TYPES, FREQUENCIES,
  debitCards, debitCardLink, isDebitCard, resolveSpendAccount,
  type Account, type Category, type Txn,
} from '../logic'
import { loanList, createLoan, loanMove, closeLoan, reopenLoan, type Loan, type LoanKind, type LoanStep } from '../loans'
import { readStatement, type StmtRow } from '../statement'
import { importRows, readScreenshot } from '../importer'
import * as AI from '../ai'
import { toast } from '../toast'

import { Card, Stat, Page, Modal, Field, Bar, BudgetImpact, Empty, MonthSwitch, CategorySelect, AccountSelect, typeLabel, statusLabel, sign, TxnTable } from './ui'
import { TxnEditor } from './editor'
import { budgetTree, monthCalendar, loanDueRule, setLoanDue, type BudgetNode } from '../v2'
// ====================================================================== Budgets
export function Budgets() {
  const db = useDb(); const now = thisMonth(); const [ym, setYm] = useState(now)
  const list = budgetStatus(db, ym)
  const later = upcomingBudgets(db, ym)
  const future = ym > now
  const [edit, setEdit] = useState<Row | null>(null)
  const [cat, setCat] = useState<string | null>(null); const [lim, setLim] = useState(''); const [roll, setRoll] = useState(false); const [start, setStart] = useState(now)
  const open = (b?: Row) => { setEdit(b ?? ({} as Row)); setCat(b?.categoryId ?? null); setLim(b ? String(b.monthlyLimitPaise / 100) : ''); setRoll(!!b?.rollover); setStart(b?.startMonth ?? (future ? ym : now)) }
  // A budget is one row per category: picking a category that already has one replaces it.
  const clash = cat && cat !== edit?.uid ? db.get('budgets', cat) : null
  const choices = budgetStartChoices(now)
  const startOptions = edit?.startMonth && edit.startMonth < now ? [edit.startMonth, ...choices] : choices
  const BudgetRowView = (b: any) => <div key={b.uid} className="budget" onClick={() => open(b)}><div className="kv"><b>{b.name}{b.startMonth === ym && ym !== now && <small className="muted"> · starts this month</small>}</b><span>{money(b.spent, { paise: false })} of {money(b.available, { paise: false })}{b.available > b.monthlyLimitPaise && <small> (incl. carry-over)</small>}</span></div><Bar pct={b.pct} warn={b.pct >= 100} /><small className={b.pct >= 100 ? 'err' : 'muted'}>{b.pct >= 100 ? `Over by ${money(b.spent - b.available)}` : `${money(b.available - b.spent)} left`}{b.pending > 0 && ` · ${money(b.pending, { paise: false })} more waiting in Review`}</small></div>
  return <Page title="Budgets" actions={<button className="primary" onClick={() => open()}>+ Set a budget</button>}>
    <MonthSwitch ym={ym} set={setYm} max={addMonths(now, 24)} />
    {future && <p className="muted">Planning ahead: this is how {monthLabel(ym)} will start. Spending is counted, and any carry-over added, once the month begins.</p>}
    {!list.length ? <Empty>{later.length || db.rows('budgets').length ? `No budgets apply in ${monthLabel(ym)}.` : 'No budgets yet. Set a monthly limit for any category; a parent category includes its subcategories. You can also start one from a future month.'}</Empty> :
      <Card title={future ? `Budgets in ${monthLabel(ym)}` : undefined}>{(() => { const { tops, orphans } = budgetTree(db, ym); const one = (b: any, sub = false) => <div key={b.uid} className={sub ? 'sub-budget' : ''}>{BudgetRowView(b)}</div>
        return <>{tops.map((t: BudgetNode) => <div key={t.uid} className="budget-group">{one(t)}{t.subs.map(x => one(x, true))}
          {t.subs.length > 0 && <small className={'sub-rest ' + (t.rest < 0 ? 'err' : 'muted')}>{t.rest < 0 ? `Subcategory budgets add up to ${money(t.allocated, { paise: false })}, ${money(-t.rest, { paise: false })} more than ${t.name}'s ${money(t.available, { paise: false })}` : `${money(t.rest, { paise: false })} of ${t.name} not given to a subcategory`}</small>}</div>)}
          {orphans.map(b => one(b))}</>
      })()}</Card>}
    {later.length > 0 && <Card title="Starting later">{later.map(b => <div key={b.uid} className="budget" onClick={() => open(b)}><div className="kv"><b>{b.name}</b><span>{money(b.monthlyLimitPaise, { paise: false })} a month</span></div><small className="muted">From {monthLabel(b.startMonth)}{b.rollover ? ' · carries unspent money forward' : ''} · on your phone it appears when that month begins</small></div>)}</Card>}
    {edit && <Modal title="Budget" onClose={() => setEdit(null)}>
      <Field label="Category"><CategorySelect value={cat} onChange={setCat} kinds={['EXPENSE']} allowEmpty={false} /></Field>
      {clash && <p className="err">This category already has a budget of {money(clash.monthlyLimitPaise, { paise: false })} a month (from {monthLabel(clash.startMonth)}). Saving replaces it.</p>}
      <Field label="Monthly limit (₹)"><input inputMode="decimal" value={lim} onChange={e => setLim(e.target.value)} /></Field>
      <Field label="Starts from"><select value={start} onChange={e => setStart(e.target.value)}>{startOptions.map(m => <option key={m} value={m}>{monthLabel(m)}{m < now ? ' (already running)' : m === now ? ' (this month)' : ''}</option>)}</select></Field>
      <small className="muted">{start > now ? `Nothing is counted against it until 1 ${monthLabel(start)}. It shows under “Starting later” until then, and on your phone from that month.` : 'Counts from the 1st of the start month and repeats every month.'}{edit.uid && edit.startMonth <= now && start > now ? ' Moving the start to a later month removes it from this month until then.' : ''}</small>
      <label className="check"><input type="checkbox" checked={roll} onChange={e => setRoll(e.target.checked)} /> Carry unspent amount to next month</label>
      <footer>{edit.uid && <button className="danger" onClick={() => { db.remove('budgets', edit.uid); setEdit(null) }}>Remove</button>}<span className="grow" />
        <button className="primary" disabled={!cat || !parseRupees(lim)} onClick={() => { if (edit.uid && edit.uid !== cat) db.remove('budgets', edit.uid); db.put('budgets', { categoryId: cat, monthlyLimitPaise: parseRupees(lim), rollover: roll ? 1 : 0, startMonth: start }); setEdit(null) }}>Save</button></footer>
    </Modal>}
  </Page>
}

// ====================================================================== Recurring & due
export function Recurring() {
  const db = useDb(); const today = istDate(Date.now())
  const rules = db.rows('recurring_rules').map(r => ({ ...r, due: r.active ? nextDue(r.startDate, r.frequency, today) : null }) as Row & { due: string | null }).sort((a, b) => (a.due ?? '9') < (b.due ?? '9') ? -1 : 1)
  const plans = db.rows('investments').filter(i => i.status === 'ACTIVE' && i.installmentPaise && i.frequency !== 'ONE_TIME').map(i => ({ ...i, due: nextDue(i.startDate, i.frequency, today) }) as Row & { due: string | null }).filter(i => i.due && (!i.maturityDate || i.due <= i.maturityDate))
  const [edit, setEdit] = useState<Row | null>(null)
  const [view, setView] = useState<'list' | 'calendar'>('list'); const [cm, setCm] = useState(thisMonth())
  return <Page title="Recurring & due" actions={<><div className="tabs inline">{(['list', 'calendar'] as const).map(v => <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === 'list' ? 'List' : 'Calendar'}</button>)}</div>{<button className="primary" onClick={() => setEdit({ type: 'EXPENSE', frequency: 'MONTHLY', startDate: today, remindDaysBefore: 3, active: 1 } as any)}>+ Add recurring payment</button>}</>}>
    {view === 'calendar' && <BillsCalendar ym={cm} setYm={setCm} />}
    {view === 'list' && <><Card title="Recurring payments">{!rules.length ? <Empty>Rent, subscriptions, EMIs, bills… add them to see what is due.</Empty> :
      <table className="tbl"><thead><tr><th>Name</th><th>Every</th><th>Next due</th><th>Last paid</th><th className="r">Amount</th></tr></thead>
        <tbody>{rules.map(r => <tr key={r.uid} className="click" onClick={() => setEdit(r)}><td>{r.name}{!r.active && <small className="tag">paused</small>}</td><td>{r.frequency.toLowerCase().replace('_', '-')}</td><td>{r.due ? fmtDay(fromIstDate(r.due)) : '—'}</td><td>{r.lastPaidDate ? fmtDay(fromIstDate(r.lastPaidDate)) : '—'}</td><td className="r">{money(r.amountPaise)}</td></tr>)}</tbody></table>}</Card>
    <Card title="Policy premiums & instalments due">{!plans.length ? <Empty>No upcoming premiums.</Empty> :
      <table className="tbl"><tbody>{plans.map(p => <tr key={p.uid} className="click" onClick={() => go('policies/' + p.uid)}><td>{p.name}</td><td>{PLAN_KINDS[p.kind] ?? p.kind}</td><td>{fmtDay(fromIstDate(p.due!))}</td><td className="r">{money(p.installmentPaise)}</td></tr>)}</tbody></table>}</Card>
    </>}
    {edit && <RecurringEditor r={edit} onClose={() => setEdit(null)} />}
  </Page>
}

/** Month grid of everything due: bills, EMIs, income, loan due dates, policy premiums. */
function BillsCalendar({ ym, setYm }: { ym: string; setYm: (s: string) => void }) {
  const db = useDb(); const items = monthCalendar(db, ym); const today = istDate(Date.now())
  const [y, m] = ym.split('-').map(Number); const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7 // Monday first
  const out = items.filter(i => i.kind !== 'income').reduce((s, i) => s + i.amountPaise, 0); const inc = items.filter(i => i.kind === 'income').reduce((s, i) => s + i.amountPaise, 0)
  return <Card title={<>Due in {monthLabel(ym)}</>} actions={<MonthSwitch ym={ym} set={setYm} max={addMonths(thisMonth(), 12)} />}>
    <p className="muted">Going out {money(out, { paise: false })}{inc ? ` · coming in ${money(inc, { paise: false })}` : ''}</p>
    <div className="cal">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <b key={d} className="cal-h">{d}</b>)}
      {Array.from({ length: lead }, (_, i) => <div key={'x' + i} className="cal-d empty" />)}
      {Array.from({ length: days }, (_, i) => { const d = `${ym}-${String(i + 1).padStart(2, '0')}`; const here = items.filter(x => x.date === d)
        return <div key={d} className={'cal-d' + (d === today ? ' today' : '') + (here.length ? ' has' : '')}><span className="cal-n">{i + 1}</span>
          {here.map((x, j) => <div key={j} className={'cal-i ' + x.kind} title={`${x.name} · ${money(x.amountPaise)}`}>{x.name} <b>{money(x.amountPaise, { paise: false })}</b></div>)}</div> })}
    </div>
  </Card>
}
function RecurringEditor({ r, onClose }: { r: Row; onClose: () => void }) {
  const db = useDb(); const [x, setX] = useState<any>(r); const [amt, setAmt] = useState(r.amountPaise ? String(r.amountPaise / 100) : '')
  return <Modal title={r.uid ? 'Recurring payment' : 'Add recurring payment'} onClose={onClose}>
    <div className="grid2">
      <Field label="Name"><input value={x.name ?? ''} onChange={e => setX({ ...x, name: e.target.value })} /></Field>
      <Field label="Amount (₹)"><input value={amt} onChange={e => setAmt(e.target.value)} /></Field>
      <Field label="Type"><select value={x.type} onChange={e => setX({ ...x, type: e.target.value })}>{TYPES.map(t => <option key={t} value={t}>{typeLabel(t)}</option>)}</select></Field>
      <Field label="Every"><select value={x.frequency} onChange={e => setX({ ...x, frequency: e.target.value })}>{FREQUENCIES.map(f => <option key={f}>{f}</option>)}</select></Field>
      <Field label="First due date"><input type="date" value={x.startDate} onChange={e => setX({ ...x, startDate: e.target.value, nextDueDate: e.target.value })} /></Field>
      <Field label="Remind days before"><input type="number" value={x.remindDaysBefore} onChange={e => setX({ ...x, remindDaysBefore: Number(e.target.value) })} /></Field>
      <Field label="Category"><CategorySelect value={x.categoryId} onChange={v => setX({ ...x, categoryId: v })} /></Field>
      <Field label="Account"><AccountSelect value={x.accountId} onChange={v => setX({ ...x, accountId: v })} /></Field>
    </div>
    <label className="check"><input type="checkbox" checked={!!x.active} onChange={e => setX({ ...x, active: e.target.checked ? 1 : 0 })} /> Active</label>
    <footer>{r.uid && <button className="danger" onClick={() => { db.remove('recurring_rules', r.uid); onClose() }}>Delete</button>}<span className="grow" />
      <button className="primary" disabled={!x.name || !parseRupees(amt)} onClick={() => { db.put('recurring_rules', { ...x, amountPaise: parseRupees(amt), nextDueDate: nextDue(x.startDate, x.frequency, istDate(Date.now())) ?? x.startDate }, r.uid); onClose() }}>Save</button></footer>
  </Modal>
}

// ====================================================================== Goals
export function Goals() {
  const db = useDb(); const goals = db.rows('savings_goals').filter(g => !g.archived); const contrib = db.rows('goal_contributions')
  const [edit, setEdit] = useState<any>(null); const [add, setAdd] = useState<Row | null>(null); const [amt, setAmt] = useState('')
  return <Page title="Goals" actions={<button className="primary" onClick={() => setEdit({ kind: 'SAVINGS', createdAt: Date.now() })}>+ New goal</button>}>
    {!goals.length && <Empty>Emergency fund, a trip, a purchase — set a target and add to it.</Empty>}
    <div className="cards">{goals.map(g => { const saved = contrib.filter(c => c.goalId === g.uid).reduce((s, c) => s + c.amountPaise, 0); const pct = Math.round(saved * 100 / Math.max(1, g.targetPaise))
      return <Card key={g.uid} title={g.name} actions={<><button className="link" onClick={() => setEdit(g)}>Edit</button><button onClick={() => { setAdd(g); setAmt('') }}>+ Add money</button></>}>
        <div className="kv"><span>{money(saved, { paise: false })} of {money(g.targetPaise, { paise: false })}</span><b>{pct}%</b></div><Bar pct={pct} />
        {g.targetDate && <small className="muted">By {fmtDay(fromIstDate(g.targetDate))}</small>}
        {(() => { const cs = contrib.filter(c => c.goalId === g.uid).map(c => ({ amountPaise: c.amountPaise, dateMillis: c.dateMillis })); const today = istDate(Date.now())
          return <><GoalProjection g={goalReport(g.targetPaise, cs, g.targetDate ?? null, today)} /><GoalSimulator targetPaise={g.targetPaise} contributions={cs} targetDate={g.targetDate ?? null} today={today} /></> })()}</Card> })}</div>
    {edit && <Modal title="Goal" onClose={() => setEdit(null)}>
      <Field label="Name"><input value={edit.name ?? ''} onChange={e => setEdit({ ...edit, name: e.target.value })} /></Field>
      <Field label="Kind"><select value={edit.kind} onChange={e => setEdit({ ...edit, kind: e.target.value })}><option value="SAVINGS">Savings</option><option value="EMERGENCY">Emergency fund</option><option value="PURCHASE">Purchase</option></select></Field>
      <Field label="Target (₹)"><input value={edit.t ?? (edit.targetPaise ? edit.targetPaise / 100 : '')} onChange={e => setEdit({ ...edit, t: e.target.value })} /></Field>
      <Field label="Target date (optional)"><input type="date" value={edit.targetDate ?? ''} onChange={e => setEdit({ ...edit, targetDate: e.target.value || null })} /></Field>
      <footer>{edit.uid && <button className="danger" onClick={() => { db.put('savings_goals', { archived: 1 }, edit.uid); setEdit(null) }}>Archive</button>}<span className="grow" />
        <button className="primary" onClick={() => { const { t, ...g } = edit; const p = parseRupees(String(t ?? g.targetPaise / 100)); if (!g.name || !p) return; db.put('savings_goals', { ...g, targetPaise: p, archived: 0 }, g.uid); setEdit(null) }}>Save</button></footer></Modal>}
    {add && <Modal title={`Add to ${add.name}`} onClose={() => setAdd(null)}><Field label="Amount (₹)"><input autoFocus value={amt} onChange={e => setAmt(e.target.value)} /></Field>
      <footer><span className="grow" /><button className="primary" onClick={() => { const p = parseRupees(amt); if (p) db.put('goal_contributions', { goalId: add.uid, amountPaise: p, dateMillis: Date.now() }); setAdd(null) }}>Add</button></footer></Modal>}
  </Page>
}

// ====================================================================== Loans (lent & borrowed)
const LOAN_TITLES: Record<string, string> = {
  'LENT:principal': 'Lend more', 'LENT:repayment': 'Money received back', 'BORROWED:principal': 'Borrow more', 'BORROWED:repayment': 'Pay back',
}
const AUTO_NOTE = /^(Lent to|Borrowed from|Received back from|Paid back to) /
/** One loan's money movements as a short timeline (replaces the wide transactions table, which overflowed the card). */
function LoanHistory({ loan }: { loan: Loan }) {
  const db = useDb()
  return <ol className="timeline">{[...loan.entries].reverse().map(e => {
    const intoLoan = e.toAccountId === loan.uid
    const principal = (loan.kind === 'LENT') === intoLoan                // lending out / borrowing in
    const label = loan.kind === 'LENT' ? (principal ? 'Lent' : 'Received back') : (principal ? 'Borrowed' : 'Paid back')
    const mine = intoLoan ? e.accountId : e.toAccountId
    const comingToMe = !intoLoan                                          // money left the loan book, i.e. arrived in one of my accounts
    return <li key={e.uid} onClick={() => go('txns')}>
      <i className={'dot ' + (comingToMe ? 'in' : 'out')} />
      <div className="tl-main"><b>{label}</b><span className="muted">{fmtDay(e.dateMillis)} · {comingToMe ? 'into' : 'from'} {accountLabel(db, mine)}{e.status !== 'POSTED' && ' · ' + statusLabel(e.status)}</span>
        {e.note && !AUTO_NOTE.test(e.note) && <span className="muted tl-note">{e.note}</span>}</div>
      <b className={'tl-amt ' + (comingToMe ? 'pos' : 'neg')}>{comingToMe ? '+' : '−'}{money(e.amountPaise, { paise: false })}</b></li>
  })}</ol>
}

export function Loans() {
  const db = useDb(); const all = loanList(db)
  const [show, setShow] = useState<'ALL' | LoanKind>('ALL')
  const open = all.filter(l => !l.closed); const closed = all.filter(l => l.closed)
  const lentOpen = open.filter(l => l.kind === 'LENT'); const borrowedOpen = open.filter(l => l.kind === 'BORROWED')
  const lentPending = lentOpen.reduce((a, l) => a + Math.max(0, l.pending), 0)
  const owePending = borrowedOpen.reduce((a, l) => a + Math.max(0, l.pending), 0)
  const shown = open.filter(l => show === 'ALL' || l.kind === show)
  const [modal, setModal] = useState<{ kind: LoanKind; loan?: Loan; step: LoanStep } | null>(null)
  const [history, setHistory] = useState<string | null>(null)
  const close = (l: Loan) => {
    const msg = l.pending > 0 ? `${money(l.pending)} is still ${l.kind === 'LENT' ? 'unpaid by' : 'unpaid to'} ${l.person}. Close this loan anyway (treat it as settled / written off)?` : `Close the loan with ${l.person}?`
    if (confirm(msg)) { closeLoan(db, l.uid); toast(`Loan with ${l.person} closed`) }
  }
  const card = (l: Loan) => {
    const pct = l.principal > 0 ? Math.min(100, Math.round(l.settled * 100 / l.principal)) : 0
    const lent = l.kind === 'LENT'; const settled = l.pending <= 0
    const note = l.note && !AUTO_NOTE.test(l.note) ? l.note : null
    return <section key={l.uid} className={'card loan ' + (lent ? 'is-lent' : 'is-borrowed')}>
      <div className="loan-top">
        <div className="avatar" aria-hidden>{(l.person.trim()[0] ?? '?').toUpperCase()}</div>
        <div className="loan-who"><h3>{l.person}</h3><span className="muted">{lent ? 'You lent' : 'You borrowed'}{l.startMillis ? ' · ' + fmtDay(l.startMillis) : ''}</span></div>
        <span className={'status ' + (settled ? 'done' : lent ? 'owes' : 'owe')}>{settled ? 'Settled' : lent ? 'Owes you' : 'You owe'}</span>
      </div>
      {note && <p className="loan-note">{note}</p>}
      {(() => { const r = loanDueRule(db, l.uid); const overdue = r && !settled && r.startDate < istDate(Date.now()); return !settled && <p className={'loan-due ' + (overdue ? 'err' : 'muted')}>
        {r ? <>{lent ? 'Due back' : 'Pay back by'} {fmtDay(fromIstDate(r.startDate))}{overdue ? ' — overdue' : ''} · </> : null}
        <label>{r ? 'change: ' : 'Due date: '}<input type="date" className="mini" value={r?.startDate ?? ''} onChange={e => { setLoanDue(db, l.uid, l.kind, l.person, e.target.value || null, Math.max(0, l.pending)); toast(e.target.value ? 'Due date saved — your phone reminds you 3 days before' : 'Due date removed') }} /></label>
        {r && <> · <button className="link" onClick={() => setLoanDue(db, l.uid, l.kind, l.person, null, 0)}>clear</button></>}</p> })()}
      <div className="loan-nums">
        <div><span>{lent ? 'Lent' : 'Borrowed'}</span><b>{money(l.principal, { paise: false })}</b></div>
        <div><span>{lent ? 'Received' : 'Paid back'}</span><b>{money(l.settled, { paise: false })}</b></div>
        <div className="pending"><span>{l.pending < 0 ? 'Extra' : 'Pending'}</span><b>{money(Math.abs(l.pending), { paise: false })}</b></div>
      </div>
      <div className="loan-progress"><Bar pct={pct} ok /><small className="muted">{pct}% {lent ? 'received back' : 'paid back'}</small></div>
      <div className="loan-actions">
        <button className="primary" onClick={() => setModal({ kind: l.kind, loan: l, step: 'repayment' })}>{lent ? 'Money received' : 'I paid back'}</button>
        <button onClick={() => setModal({ kind: l.kind, loan: l, step: 'principal' })}>{lent ? 'Lend more' : 'Borrow more'}</button>
        <span className="grow" />
        <button className="link" onClick={() => setHistory(history === l.uid ? null : l.uid)}>{history === l.uid ? 'Hide history' : `History (${l.entries.length})`}</button>
        <button className="link muted-link" onClick={() => close(l)}>Close loan</button>
      </div>
      {history === l.uid && <LoanHistory loan={l} />}
    </section>
  }
  return <Page title="Loans" actions={<><button onClick={() => setModal({ kind: 'BORROWED', step: 'principal' })}>+ I borrowed</button><button className="primary" onClick={() => setModal({ kind: 'LENT', step: 'principal' })}>+ I lent</button></>}>
    <div className="stats">
      <div className="stat pos"><span>Owed to you</span><b>{money(lentPending, { paise: false })}</b><small className="muted">{lentOpen.length} open</small></div>
      <div className={'stat ' + (owePending ? 'neg' : '')}><span>You owe</span><b>{money(owePending, { paise: false })}</b><small className="muted">{borrowedOpen.length} open</small></div>
      <div className="stat"><span>Net position</span><b>{money(lentPending - owePending, { paise: false })}</b><small className="muted">{lentPending >= owePending ? 'more is owed to you' : 'you owe more than you are owed'}</small></div>
    </div>
    {open.length > 0 && <div className="tabs">{([['ALL', `All (${open.length})`], ['LENT', `Lent (${lentOpen.length})`], ['BORROWED', `Borrowed (${borrowedOpen.length})`]] as const).map(([k, label]) =>
      <button key={k} className={show === k ? 'on' : ''} onClick={() => setShow(k)}>{label}</button>)}</div>}
    {!open.length ? <div className="card loan-empty"><h3>No open loans</h3><p className="muted">Use “+ I lent” when you give money to someone. It comes out of the account you choose, is not counted as spending, and stays here until you close it yourself.</p></div>
      : !shown.length ? <Empty>Nothing here.</Empty> : <div className="loans-grid">{shown.map(card)}</div>}
    {closed.length > 0 && <Card title={`Closed loans (${closed.length})`}><div className="closed-list">{closed.map(l => <div key={l.uid} className="closed-row">
      <div className="avatar small" aria-hidden>{(l.person.trim()[0] ?? '?').toUpperCase()}</div>
      <div className="grow"><b>{l.person}</b><div className="muted">{l.kind === 'LENT' ? 'Lent' : 'Borrowed'} {money(l.principal, { paise: false })} · {l.pending !== 0 ? `${money(Math.abs(l.pending), { paise: false })} ${l.pending > 0 ? 'written off' : 'extra'}` : 'fully settled'}</div></div>
      <button className="link" onClick={() => reopenLoan(db, l.uid)}>Reopen</button></div>)}</div></Card>}
    {modal && <LoanModal {...modal} onClose={() => setModal(null)} />}
  </Page>
}

function LoanModal({ kind, loan, step, onClose }: { kind: LoanKind; loan?: Loan; step: LoanStep; onClose: () => void }) {
  const db = useDb(); const lent = kind === 'LENT'
  const intoLoan = lent === (step === 'principal') // money leaves one of my accounts
  const [person, setPerson] = useState('')
  const [amt, setAmt] = useState(loan && step === 'repayment' && loan.pending > 0 ? String(loan.pending / 100) : '')
  const [date, setDate] = useState(istDate(Date.now())); const [method, setMethod] = useState('UPI'); const [note, setNote] = useState('')
  const [acct, setAcct] = useState<string | null>(accounts(db).find(a => a.kind === 'BANK')?.uid ?? null)
  const [err, setErr] = useState('')
  const paise = parseRupees(amt) ?? 0
  const title = loan ? `${LOAN_TITLES[kind + ':' + step]} · ${loan.person}` : lent ? 'Lend money' : 'Borrow money'
  const save = () => {
    if (!paise) return setErr('Enter an amount.')
    if (!acct) return setErr(intoLoan ? 'Choose the account the money came from.' : 'Choose the account the money went into.')
    const m = { amountPaise: paise, dateMillis: fromIstDate(date), accountId: acct, method, note: note || null }
    try {
      if (loan) loanMove(db, loan.uid, kind, loan.person, step, m)
      else createLoan(db, kind, person, m)
    } catch (e: any) { return setErr(e.message) }
    if (loan && step === 'repayment' && paise >= loan.pending && loan.pending > 0) toast(`${loan.person} is fully settled — close the loan when you are ready`, 'ok')
    else toast(`${money(paise, { paise: false })} recorded`)
    onClose()
  }
  return <Modal title={title} onClose={onClose}>
    {!loan && <Field label={lent ? 'Lent to (person)' : 'Borrowed from (person)'}><input autoFocus value={person} onChange={e => setPerson(e.target.value)} placeholder="Name" /></Field>}
    <div className="grid2">
      <Field label="Amount (₹)"><input inputMode="decimal" autoFocus={!!loan} value={amt} onChange={e => setAmt(e.target.value)} /></Field>
      <Field label="Date"><input type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} /></Field>
      <Field label="Method"><select value={method} onChange={e => { setMethod(e.target.value); if (e.target.value === 'CASH') { const c = cashAccount(db); if (c) setAcct(c.uid) } }}>{METHODS.map(m => <option key={m}>{m}</option>)}</select></Field>
      <Field label={intoLoan ? 'Paid from account' : 'Received into account'}><AccountSelect cards value={acct} onChange={setAcct} /></Field>
    </div>
    <Field label="Note"><input value={note} onChange={e => setNote(e.target.value)} placeholder={loan ? '' : 'What it was for, when it is due…'} /></Field>
    {loan && step === 'repayment' && paise > loan.pending && loan.pending > 0 && <p className="muted">That is {money(paise - loan.pending)} more than what is pending (for example interest). It will show as extra.</p>}
    <p className="muted">Not counted as {intoLoan ? 'spending' : 'income'}. {intoLoan ? 'Your account balance goes down by this amount' : 'Your account balance goes up by this amount'}.</p>
    {err && <p className="err">{err}</p>}
    <footer><span className="grow" /><button className="primary" onClick={save}>Save</button></footer>
  </Modal>
}

