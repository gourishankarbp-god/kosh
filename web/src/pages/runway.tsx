import { useMemo, useRef, useState } from 'react'
import { useDb } from '../app'
import { compact, fmtDay, fromIstDate, money } from '../logic'
import { addDays } from '../planning'
import { planFlows, runway, today } from '../plandata'
import { Card, Page, Stat, Empty } from './ui'

/** Cashflow runway: where spendable money is heading over the next year. Local maths only. */
export function Runway() {
  const db = useDb()
  const f = useMemo(() => runway(db), [db.version])
  const flows = planFlows(db)
  const t = today()
  const tone = (v: number) => v < 0 ? 'neg' : ''
  return <Page title="Cashflow runway">
    <p className="muted">Starts from your bank, wallet and cash balances minus credit-card dues, adds recurring income and takes off recurring bills and premiums on their due dates,
      and in between takes off your everyday spending at the recent average ({money(f.dailySpendPaise, { paise: false })} a day). An estimate, worked out on this device.</p>
    <div className="stats">
      <Stat label="Today" value={money(f.startPaise, { paise: false })} tone={tone(f.startPaise)} />
      <Stat label="In 30 days" value={money(f.at(30), { paise: false })} tone={tone(f.at(30))} />
      <Stat label="In 90 days" value={money(f.at(90), { paise: false })} tone={tone(f.at(90))} />
      <Stat label="In a year" value={money(f.at(365), { paise: false })} tone={tone(f.at(365))} />
    </div>
    <Card title="Projected spendable money, next 12 months">
      <RunwayChart daily={f.daily} start={t} />
      <p className={f.runsOutOn ? 'err' : 'muted'}>{f.startPaise < 0 ? 'Card dues are already more than your bank, wallet and cash balances.' : f.runsOutOn ? `At this pace the money runs out around ${fmtDay(fromIstDate(f.runsOutOn))}.` : `Lowest point: ${money(f.lowestPaise, { paise: false })} on ${fmtDay(fromIstDate(f.lowestOn))}.`}</p>
    </Card>
    <Card title="Included recurring money">{!flows.length ? <Empty>No recurring payments or incomes yet — add salary, rent and EMIs under Plan › Recurring & due for a better forecast.</Empty> :
      <table className="tbl"><tbody>{flows.map(x => <tr key={x.key}><td>{x.name}</td><td>{x.frequency.toLowerCase().replace('_', '-')}</td><td>next {fmtDay(fromIstDate(x.nextDue))}</td><td className={'r amt ' + (x.income ? 'INCOME' : 'EXPENSE')}>{x.income ? '+' : '−'}{money(x.amountPaise, { paise: false })}</td></tr>)}</tbody></table>}</Card>
  </Page>
}

function RunwayChart({ daily, start }: { daily: number[]; start: string }) {
  const W = 760, H = 240, L = 56, R = 12, T = 12, B = 26
  // Round tick steps (1, 2 or 5 × a power of ten) so axis labels read cleanly.
  const lo = Math.min(0, ...daily), hi = Math.max(0, ...daily); const raw = (hi - lo || 100) / 4
  const p10 = 10 ** Math.floor(Math.log10(raw)); const step = [1, 2, 5, 10].map(k => k * p10).find(k => k >= raw)!
  const min = Math.floor(lo / step) * step, max = Math.ceil(hi / step) * step; const span = max - min || 1
  const x = (i: number) => L + (i / (daily.length - 1)) * (W - L - R)
  const y = (v: number) => T + (1 - (v - min) / span) * (H - T - B)
  const path = daily.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  const ticks = Array.from({ length: Math.round(span / step) + 1 }, (_, k) => min + k * step)
  const months = Array.from({ length: 13 }, (_, k) => k * 30.4).filter(d => d < daily.length)
  const [hover, setHover] = useState<number | null>(null); const ref = useRef<SVGSVGElement>(null)
  const move = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect(); const px = (e.clientX - r.left) * W / r.width
    setHover(Math.max(0, Math.min(daily.length - 1, Math.round((px - L) / (W - L - R) * (daily.length - 1)))))
  }
  return <div className="chart">
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Projected balance over the next 12 months" onPointerMove={move} onPointerLeave={() => setHover(null)}>
      {ticks.map((v, k) => <g key={k}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" /><text x={L - 6} y={y(v) + 4} className="axis" textAnchor="end">{compact(v)}</text></g>)}
      {min < 0 && <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="zero" />}
      {months.map((d, k) => k % 2 === 0 && <text key={k} x={x(d)} y={H - 6} className="axis" textAnchor="middle">{new Date(Date.parse(addDays(start, Math.round(d)))).toLocaleDateString('en-IN', { month: 'short' })}</text>)}
      <path d={path} className="line" />
      {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="cross" /><circle cx={x(hover)} cy={y(daily[hover])} r={4.5} className="dot" /></g>}
    </svg>
    {hover !== null && <div className="tip" style={{ left: `${x(hover) / W * 100}%` }}><b>{money(daily[hover], { paise: false })}</b><span>{fmtDay(fromIstDate(addDays(start, hover)))}</span></div>}
  </div>
}
