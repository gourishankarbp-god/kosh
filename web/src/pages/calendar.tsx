import { useState } from 'react'
import { useDb } from '../app'
import { addMonths, fmtDay, fromIstDate, money, monthLabel, thisMonth } from '../logic'
import { calendar } from '../planning'
import { planFlows, today } from '../plandata'
import { Card, MonthSwitch } from './ui'

const KIND: Record<string, string> = { BILL: 'Bill', INCOME: 'Income', LIC: 'LIC', INSURANCE: 'Insurance', BOND: 'Bond', RD: 'RD', FD: 'FD' }

/** Month grid of everything due: recurring bills, EMIs, incomes and policy premiums. */
export function BillsCalendar() {
  const db = useDb(); const [ym, setYm] = useState(thisMonth())
  const flows = planFlows(db); const days = calendar(flows, ym)
  const [y, m] = ym.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay() // 0 = Sunday
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const now = today(); const cells = [...Array(first).fill(null), ...Array.from({ length: last }, (_, i) => i + 1)]
  const out = [...days.values()].flat().reduce((s, f) => s + (f.income ? 0 : f.amountPaise), 0)
  const inc = [...days.values()].flat().reduce((s, f) => s + (f.income ? f.amountPaise : 0), 0)
  return <Card title="Bills & EMI calendar" actions={<MonthSwitch ym={ym} set={setYm} max={addMonths(thisMonth(), 12)} />}>
    <p className="muted">{monthLabel(ym)}: {money(out, { paise: false })} due out{inc > 0 && <>, {money(inc, { paise: false })} expected in</>}. Tap a payment under Recurring to change it.</p>
    <div className="cal">
      {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <div key={d} className="cal-h">{d}</div>)}
      {cells.map((d, i) => {
        const date = d && `${ym}-${String(d).padStart(2, '0')}`
        return <div key={i} className={'cal-d' + (!d ? ' empty' : '') + (date === now ? ' today' : '') + (date && date < now ? ' past' : '')}>
          {d && <b>{d}</b>}
          {d && (days.get(d) ?? []).map(f => <div key={f.key} className={'cal-i ' + (f.income ? 'in' : 'out')} title={`${f.name} · ${KIND[f.kind] ?? f.kind} · ${money(f.amountPaise)}`}>
            <span>{f.name}</span><small>{f.income ? '+' : ''}{money(f.amountPaise, { paise: false })}</small></div>)}
        </div>
      })}
    </div>
    <BrowserReminders />
  </Card>
}

function BrowserReminders() {
  const supported = typeof Notification !== 'undefined'
  const [on, setOn] = useState(supported && Notification.permission === 'granted' && localStorage.getItem('kosh.remind') === '1')
  if (!supported) return null
  return <p className="muted">{on ? <>Reminders are on in this browser (shown when Kosh is open). <button className="link" onClick={() => { localStorage.setItem('kosh.remind', '0'); setOn(false) }}>Turn off</button></>
    : <>Your phone already reminds you before each payment. <button className="link" onClick={async () => { if (await Notification.requestPermission() === 'granted') { localStorage.setItem('kosh.remind', '1'); setOn(true) } }}>Also remind me in this browser</button></>}</p>
}

/** Called when the app opens or the tab comes back: one notification per due date, within each payment's reminder window. */
export function billReminders(db: Parameters<typeof planFlows>[0]) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || localStorage.getItem('kosh.remind') !== '1') return
  const seen = new Set<string>(JSON.parse(localStorage.getItem('kosh.reminded') || '[]')); const now = today()
  for (const f of planFlows(db)) {
    const key = f.key + '@' + f.nextDue
    const daysLeft = Math.round((fromIstDate(f.nextDue) - fromIstDate(now)) / 86_400_000)
    if (seen.has(key) || f.income || daysLeft > f.remindDaysBefore) continue
    new Notification(daysLeft < 0 ? `${f.name} is overdue` : daysLeft === 0 ? `${f.name} is due today` : `${f.name} is due in ${daysLeft} day${daysLeft > 1 ? 's' : ''}`,
      { body: `${money(f.amountPaise, { paise: false })} · ${fmtDay(fromIstDate(f.nextDue))}`, tag: key, icon: './icon.svg' })
    seen.add(key)
  }
  localStorage.setItem('kosh.reminded', JSON.stringify([...seen].slice(-200)))
}
