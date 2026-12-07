// Pure planning maths: bills calendar, cashflow runway, shared-expense balances.
// Same rules as app/.../engine/Planning.kt — change both together. Dates are 'YYYY-MM-DD' (IST calendar days).
import { nextDue } from './logic'

export type Flow = { key: string; name: string; amountPaise: number; income: boolean; start: string; frequency: string; nextDue: string }

export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10)
const following = (f: Flow, d: string) => f.frequency === 'ONE_TIME' ? null : nextDue(f.start, f.frequency, addDays(d, 1))

/** Every due date of `f` from its next due date that falls in [from, to]. */
export function occurrences(f: Flow, from: string, to: string): string[] {
  const out: string[] = []
  for (let d: string | null = f.nextDue; d && d <= to && out.length < 400; d = following(f, d)) if (d >= from) out.push(d)
  return out
}

/** Day of month -> what is due that day in month `ym` ('YYYY-MM'). */
export function calendar<F extends Flow>(flows: F[], ym: string): Map<number, F[]> {
  const [y, m] = ym.split('-').map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const out = new Map<number, F[]>()
  for (const f of flows) for (const d of occurrences(f, `${ym}-01`, `${ym}-${String(last).padStart(2, '0')}`)) {
    const day = Number(d.slice(8)); out.set(day, [...(out.get(day) ?? []), f])
  }
  return new Map([...out].sort((a, b) => a[0] - b[0]))
}

export type Forecast = { startPaise: number; dailySpendPaise: number; daily: number[]; lowestPaise: number; lowestOn: string; runsOutOn: string | null; at: (days: number) => number }

/** Projects spendable money for `days` days: incomes/bills on their dates, everyday spending at the average daily rate. Overdue bills count today. */
export function forecast(startPaise: number, today: string, flows: Flow[], dailySpendPaise: number, days = 365): Forecast {
  const end = addDays(today, days); const byDay = new Map<string, number>()
  for (const f of flows) for (const d of occurrences(f, f.nextDue < today ? f.nextDue : today, end)) {
    const k = d < today ? today : d; byDay.set(k, (byDay.get(k) ?? 0) + (f.income ? f.amountPaise : -f.amountPaise))
  }
  let bal = startPaise, lowest = startPaise, lowestOn = today, runsOutOn: string | null = startPaise < 0 ? today : null
  const daily: number[] = []
  for (let i = 0; i <= days; i++) {
    const d = addDays(today, i)
    bal += (byDay.get(d) ?? 0) - (i === 0 ? 0 : dailySpendPaise)
    daily.push(bal)
    if (bal < lowest) { lowest = bal; lowestOn = d }
    if (bal < 0 && !runsOutOn) runsOutOn = d
  }
  return { startPaise, dailySpendPaise, daily, lowestPaise: lowest, lowestOn, runsOutOn, at: n => daily[Math.max(0, Math.min(daily.length - 1, n))] }
}
export const averageDaily = (totalPaise: number, days: number) => days <= 0 ? 0 : Math.round(totalPaise / days)

// ------------------------------------------------------------ shared expenses (null = me)
export type PersonId = string | null
export type Bill = { paidBy: PersonId; totalPaise: number; shares: { personId: PersonId; paise: number }[] }
export type Settlement = { from: PersonId; to: PersonId; paise: number }
export type Transfer = { from: PersonId; to: PersonId; paise: number }

export function splitEqual(total: number, n: number): number[] {
  const base = Math.floor(total / n), extra = total % n
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0))
}
/** Largest-remainder rounding so the parts add up exactly. */
export function splitWeighted(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0); if (!(sum > 0)) throw new Error('Weights must add up to more than zero')
  const raw = weights.map(w => total * w / sum); const parts = raw.map(Math.floor)
  let left = total - parts.reduce((a, b) => a + b, 0)
  raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { parts[i]++; left-- } })
  return parts
}
const K = (p: PersonId) => p ?? '' // Map key for "me"
/** Positive = is owed money, negative = owes money; sums to zero. Key '' = me. */
export function balances(bills: Bill[], settlements: Settlement[]): Map<string, number> {
  const net = new Map<string, number>(); const add = (p: PersonId, v: number) => net.set(K(p), (net.get(K(p)) ?? 0) + v)
  bills.forEach(b => { add(b.paidBy, b.totalPaise); b.shares.forEach(s => add(s.personId, -s.paise)) })
  settlements.forEach(s => { add(s.from, s.paise); add(s.to, -s.paise) })
  return new Map([...net].filter(([, v]) => v !== 0))
}
/** Fewest payments to settle up: biggest debtor pays biggest creditor, repeatedly. */
export function simplify(net: Map<string, number>): Transfer[] {
  const cred = [...net].filter(([, v]) => v > 0).map(([k, v]) => [k, v] as [string, number])
  const debt = [...net].filter(([, v]) => v < 0).map(([k, v]) => [k, -v] as [string, number])
  const out: Transfer[] = []; const P = (k: string): PersonId => k === '' ? null : k
  while (cred.length && debt.length) {
    cred.sort((a, b) => b[1] - a[1]); debt.sort((a, b) => b[1] - a[1])
    const x = Math.min(cred[0][1], debt[0][1])
    out.push({ from: P(debt[0][0]), to: P(cred[0][0]), paise: x })
    if ((cred[0][1] -= x) === 0) cred.shift()
    if ((debt[0][1] -= x) === 0) debt.shift()
  }
  return out
}
