// Kosh 1.5.0 (web): spending calendar, goal simulator and Arrange Home. Same rules as the phone
// (Heatmap.kt, Simulator.kt, DashboardScreen.kt ArrangeHomeDialog); all figures come from analytics.ts.
import { useState } from 'react'
import { useDb } from './app'
import * as A from './analytics'
import { addMonths, txns, type Txn } from './logic'
import { useAmt } from './intel'
import { Card, Modal, TxnTable } from './pages/ui'
import { moveLayout, parseLayout, serializeLayout, toggleLayout, type LayoutItem } from './homeLayout'

const monthName = (ym: string, long = true) => new Date(ym + '-01T00:00:00Z').toLocaleDateString('en-IN', { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' })
const dayName = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { ...opts, timeZone: 'UTC' })
const monthRange = (ym: string): A.DateRange => ({ start: ym + '-01', end: A.addDays(addMonths(ym, 1) + '-01', -1) })

// ------------------------------------------------------------------ spending calendar (heatmap)
/** One month as a Monday-first calendar, each day coloured by its POSTED spending; click a day for its expenses. */
export function SpendHeatmap({ T, initialMonth, today }: { T: A.ATxn[]; initialMonth: string; today: string }) {
  const db = useDb(); const amt = useAmt()
  const [ym, setYm] = useState(initialMonth)
  const [sel, setSel] = useState<string | null>(null)
  const h = A.spendHeatmap(T, monthRange(ym), today)
  const go = (n: number) => { setYm(addMonths(ym, n)); setSel(null) }
  const ids = sel ? A.dayExpenses(T, sel).map(t => t.id) : []
  const byId = new Map(txns(db).map(t => [t.uid, t]))
  const list = ids.map(id => byId.get(id)).filter(Boolean) as Txn[]
  return <Card title="Spending calendar" actions={<span className="row">
    <button className="link" onClick={() => go(-1)} aria-label="Previous month">‹</button><b>{monthName(ym)}</b>
    <button className="link" onClick={() => go(1)} disabled={ym >= today.slice(0, 7)} aria-label="Next month">›</button></span>}>
    <div className="heat" role="grid" aria-label={`Spending per day, ${monthName(ym)}`}>
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <small key={'h' + i} className="muted" aria-hidden>{d}</small>)}
      {Array.from({ length: h.leadingBlanks }, (_, i) => <span key={'b' + i} />)}
      {h.days.map(d => <button key={d.date} className={`hd l${d.level}${d.future ? ' future' : ''}${d.date === sel ? ' sel' : ''}`} disabled={d.future}
        aria-pressed={d.date === sel} onClick={() => setSel(d.date === sel ? null : d.date)}
        aria-label={`${dayName(d.date, { day: 'numeric', month: 'short' })}: ${d.future ? 'not yet' : d.count === 0 ? 'no spending' : `${amt(d.amountPaise)}, ${d.count} payment${d.count === 1 ? '' : 's'}`}`}
        title={d.future ? '' : `${amt(d.amountPaise)} · ${d.count} payment${d.count === 1 ? '' : 's'}`}>{+d.date.slice(8)}</button>)}
    </div>
    <p className="muted legend">Less {[0, 1, 2, 3, 4].map(l => <i key={l} className={`hk l${l}`} />)} More · {amt(h.total)} on {h.spendDays} day{h.spendDays === 1 ? '' : 's'}</p>
    {sel ? <>
      <p><b>{dayName(sel, { weekday: 'long', day: 'numeric', month: 'long' })} · {amt(list.reduce((a, t) => a + t.amountPaise, 0))}</b></p>
      {list.length ? <TxnTable list={list} /> : <p className="muted">No saved spending on this day.</p>}
    </> : <p className="muted">Click a day to see what you spent.</p>}
  </Card>
}

// ------------------------------------------------------------------ goal simulator
export function monthsText(m: number): string {
  const y = Math.floor(m / 12), r = m % 12
  return [y > 0 ? `${y} year${y === 1 ? '' : 's'}` : null, r > 0 || y === 0 ? `${r} month${r === 1 ? '' : 's'}` : null].filter(Boolean).join(' ')
}
/** Plain-words result line of a simulation (same wording as the phone's simulationText). */
export function simulationText(s: A.GoalSimulation): string {
  if (s.remaining === 0) return 'This goal is already reached.'
  if (s.months === null) return 'Choose an amount to see when you would reach it.'
  const v = s.monthsVsTarget
  return `Reached in ${monthsText(s.months)}, around ${dayName(s.projectedDate!, { month: 'short', year: 'numeric' })}` +
    (v === null ? '.' : v > 0 ? ` — ${monthsText(v)} after your target.` : v < 0 ? ` — ${monthsText(-v)} before your target.` : ' — in your target month.')
}
/** What-if for one goal: try monthly amounts and see the projected completion date. Nothing is saved. */
export function GoalSimulator({ targetPaise, contributions, targetDate, today }: { targetPaise: number; contributions: { amountPaise: number; dateMillis: number }[]; targetDate: string | null; today: string }) {
  const amt = useAmt()
  const report = A.goalReport(targetPaise, contributions, targetDate, today)
  const scale = A.goalSimulatorScale(report)
  const [open, setOpen] = useState(false)
  const [monthly, setMonthly] = useState(scale.start)
  if (report.remaining === 0) return null
  const sim = A.goalSimulation(targetPaise, contributions, targetDate, today, monthly)
  const clamp = (v: number) => Math.min(scale.max, Math.max(scale.step, v))
  return <div className="sim">
    <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide what-if' : 'What if I save a different amount?'}</button>
    {open && <div>
      <label className="field"><span>Save <b>{amt(monthly)}</b> a month</span>
        <input type="range" min={scale.step} max={scale.max} step={scale.step} value={monthly} onChange={e => setMonthly(Number(e.target.value))} aria-label="Monthly amount" /></label>
      <p className={sim.onTrack === true ? 'pos' : sim.onTrack === false ? 'warntext' : ''} aria-live="polite">{simulationText(sim)}</p>
      <div className="row">
        {report.monthlyPace > 0 && <button className="chip" onClick={() => setMonthly(clamp(report.monthlyPace))}>Recent pace {amt(report.monthlyPace)}</button>}
        {report.requiredMonthly !== null && report.requiredMonthly > 0 && <button className="chip" onClick={() => setMonthly(clamp(report.requiredMonthly!))}>Needed for target {amt(report.requiredMonthly)}</button>}
      </div>
      <p className="muted">A what-if only: nothing is saved and no money moves.</p>
    </div>}
  </div>
}

// ------------------------------------------------------------------ Arrange Home
/** Home widgets that can be moved or hidden. Same ids as the phone where both have them (loans is web-only). */
export const HOME_WIDGETS: [string, string][] = [
  ['liquidity', 'Available money'], ['kpis', 'Income, expenses and savings'], ['health', 'Financial health'], ['budgets', 'Budgets'],
  ['upcoming', 'Coming up'], ['findings', 'Worth knowing'], ['categories', 'Where the money went'], ['trend', 'Income vs expenses'],
  ['recent', 'Recent'], ['goals', 'Goals'], ['loans', 'Lent & borrowed'],
]
const LAYOUT_KEY = 'kosh.homeLayout'
/** This browser's Home arrangement (localStorage; never synced). */
export function useHomeLayout(): [LayoutItem[], (l: LayoutItem[]) => void] {
  const known = HOME_WIDGETS.map(w => w[0])
  const [l, setL] = useState(() => { try { return parseLayout(localStorage.getItem(LAYOUT_KEY), known) } catch { return parseLayout(null, known) } })
  return [l, (n: LayoutItem[]) => { setL(n); try { localStorage.setItem(LAYOUT_KEY, serializeLayout(n)) } catch { /* private mode */ } }]
}
export function ArrangeHome({ layout, set, onClose }: { layout: LayoutItem[]; set: (l: LayoutItem[]) => void; onClose: () => void }) {
  const names = new Map(HOME_WIDGETS)
  return <Modal title="Arrange Home" onClose={onClose}>
    <p className="muted">Move cards up or down and hide the ones you don't need. Saved in this browser only.</p>
    <ul className="arrange">{layout.map((w, i) => <li key={w.id} className={w.visible ? '' : 'off'}>
      <label className="check"><input type="checkbox" checked={w.visible} onChange={() => set(toggleLayout(layout, w.id))} /> {names.get(w.id)}</label>
      <span className="grow" />
      <button onClick={() => set(moveLayout(layout, i, -1))} disabled={i === 0} aria-label={`Move ${names.get(w.id)} up`}>↑</button>
      <button onClick={() => set(moveLayout(layout, i, 1))} disabled={i === layout.length - 1} aria-label={`Move ${names.get(w.id)} down`}>↓</button>
    </li>)}</ul>
    <footer><button onClick={() => set(parseLayout(null, HOME_WIDGETS.map(w => w[0])))}>Reset</button><span className="grow" /><button className="primary" onClick={onClose}>Done</button></footer>
  </Modal>
}
