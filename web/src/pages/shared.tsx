import { useState } from 'react'
import { useDb } from '../app'
import type { Row } from '../db'
import { fmtDay, fromIstDate, istDate, money, parseRupees } from '../logic'
import { splitEqual, splitWeighted } from '../planning'
import { deleteSharedBill, people, personName, saveSharedBill, sharedBalances, sharedBills } from '../plandata'
import { toast } from '../toast'
import { Card, Page, Modal, Field, Empty, CategorySelect } from './ui'

type Mode = 'EQUAL' | 'EXACT' | 'PERCENT' | 'SHARES'
const ME = '' // "me" in form state; stored as null

/** Shared expenses: who paid what for whom, and who owes whom — kept only in your Kosh data. */
export function Shared() {
  const db = useDb()
  const { net, plan } = sharedBalances(db)
  const bills = sharedBills(db)
  const [bill, setBill] = useState<(Row & { shares?: Row[] }) | null>(null)
  const [settle, setSettle] = useState<{ from: string | null; to: string | null; paise: number } | null>(null)
  const [newPerson, setNewPerson] = useState('')
  const owedToMe = net.get(ME) ?? 0
  const addPerson = () => { if (!newPerson.trim()) return; db.put('people', { name: newPerson.trim(), note: null, archived: 0, createdAt: Date.now() }); setNewPerson('') }
  return <Page title="Shared expenses" actions={<button className="primary" onClick={() => setBill({} as Row)}>+ Add shared bill</button>}>
    <p className="muted">Split group bills, trips and flat costs with friends and family, and see who owes whom. Only you see this — nothing is sent to anyone.</p>
    <div className="cols">
      <Card title="Balances">
        {!net.size ? <Empty>Everyone is settled up.</Empty> : <>
          <p><b className={owedToMe > 0 ? 'pos' : owedToMe < 0 ? 'neg' : ''}>{owedToMe > 0 ? `You are owed ${money(owedToMe)}` : owedToMe < 0 ? `You owe ${money(-owedToMe)}` : 'You are settled up'}</b></p>
          {[...net].filter(([k]) => k !== ME).map(([k, v]) => <div key={k} className="kv"><span>{personName(db, k)}</span><b className={v < 0 ? 'neg' : 'pos'}>{v < 0 ? `owes ${money(-v)}` : `is owed ${money(v)}`}</b></div>)}
        </>}
      </Card>
      <Card title="Settle up (fewest payments)">
        {!plan.length ? <Empty>Nothing to settle.</Empty> : plan.map((p, i) => <div key={i} className="kv"><span>{personName(db, p.from)} → {personName(db, p.to)}</span>
          <span><b>{money(p.paise)}</b> <button onClick={() => setSettle(p)}>Record</button></span></div>)}
      </Card>
    </div>
    <Card title="People" actions={<span className="row"><input value={newPerson} placeholder="Name" onChange={e => setNewPerson(e.target.value)} onKeyDown={e => e.key === 'Enter' && addPerson()} /><button onClick={addPerson}>Add</button></span>}>
      {!people(db).length ? <Empty>Add the people you share costs with.</Empty> : <div className="chips">{people(db).map(p => <span key={p.uid} className="chip">{p.name}</span>)}</div>}
    </Card>
    <Card title="Bills">{!bills.length ? <Empty>No shared bills yet.</Empty> :
      <table className="tbl"><thead><tr><th>Date</th><th>What</th><th>Paid by</th><th className="r">Total</th><th className="r">Your share</th></tr></thead>
        <tbody>{bills.map(b => <tr key={b.uid} className="click" onClick={() => setBill(b)}><td>{fmtDay(b.dateMillis)}</td><td>{b.title}{b.groupName && <small className="tag">{b.groupName}</small>}</td>
          <td>{personName(db, b.paidById)}</td><td className="r">{money(b.totalPaise)}</td><td className="r">{money(b.shares.find(s => !s.personId)?.sharePaise ?? 0)}</td></tr>)}</tbody></table>}</Card>
    <Card title="Settlements">{!db.rows('settlements').length ? <Empty>No settlements recorded.</Empty> :
      <table className="tbl"><tbody>{db.rows('settlements').sort((a, b) => b.dateMillis - a.dateMillis).map(s => <tr key={s.uid}><td>{fmtDay(s.dateMillis)}</td><td>{personName(db, s.fromPersonId)} paid {personName(db, s.toPersonId)}</td>
        <td className="r">{money(s.amountPaise)}</td><td className="r"><button className="link" onClick={() => confirm('Delete this settlement?') && db.remove('settlements', s.uid)}>Delete</button></td></tr>)}</tbody></table>}</Card>
    {bill && <BillEditor bill={bill} onClose={() => setBill(null)} />}
    {settle && <SettleModal s={settle} onClose={() => setSettle(null)} />}
  </Page>
}

function SettleModal({ s, onClose }: { s: { from: string | null; to: string | null; paise: number }; onClose: () => void }) {
  const db = useDb(); const [amt, setAmt] = useState(String(s.paise / 100)); const [date, setDate] = useState(istDate(Date.now()))
  return <Modal title={`${personName(db, s.from)} pays ${personName(db, s.to)}`} onClose={onClose}>
    <div className="grid2"><Field label="Amount (₹)"><input autoFocus inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} /></Field>
      <Field label="Date"><input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field></div>
    <p className="muted">This only records the settlement. If the money moved through your bank, Kosh already has that transfer from the SMS or statement.</p>
    <footer><span className="grow" /><button className="primary" disabled={!parseRupees(amt)} onClick={() => {
      db.put('settlements', { fromPersonId: s.from, toPersonId: s.to, amountPaise: parseRupees(amt), dateMillis: fromIstDate(date), transactionId: null, note: null }); toast('Settlement recorded'); onClose()
    }}>Save</button></footer>
  </Modal>
}

function BillEditor({ bill, onClose }: { bill: Row & { shares?: Row[] }; onClose: () => void }) {
  const db = useDb(); const ppl = people(db).filter(p => !p.archived || bill.shares?.some(s => s.personId === p.uid))
  const ids = [ME, ...ppl.map(p => p.uid)]
  const [title, setTitle] = useState(bill.title ?? ''); const [group, setGroup] = useState(bill.groupName ?? '')
  const [date, setDate] = useState(istDate(bill.dateMillis ?? Date.now())); const [total, setTotal] = useState(bill.totalPaise ? String(bill.totalPaise / 100) : '')
  const [paidBy, setPaidBy] = useState<string>(bill.paidById ?? ME); const [mode, setMode] = useState<Mode>(bill.splitMode ?? 'EQUAL')
  const [inc, setInc] = useState<Set<string>>(new Set(bill.shares ? bill.shares.map(s => s.personId ?? ME) : [ME]))
  const [vals, setVals] = useState<Record<string, string>>(Object.fromEntries((bill.shares ?? []).map(s => [s.personId ?? ME, String(s.sharePaise / 100)])))
  const [asExpense, setAsExpense] = useState(false); const [cat, setCat] = useState<string | null>('other'); const [err, setErr] = useState('')
  const totalPaise = parseRupees(total) ?? 0
  const members = ids.filter(i => inc.has(i))
  let parts: number[] = []
  try {
    parts = mode === 'EQUAL' ? (members.length ? splitEqual(totalPaise, members.length) : [])
      : mode === 'EXACT' ? members.map(i => parseRupees(vals[i] ?? '') ?? 0)
      : members.length ? splitWeighted(totalPaise, members.map(i => Number(vals[i] || 0))) : []
  } catch { parts = members.map(() => 0) }
  const sum = parts.reduce((a, b) => a + b, 0)
  const myShare = parts[members.indexOf(ME)] ?? 0
  const save = () => {
    if (!title.trim()) return setErr('Say what the bill was for.')
    if (!totalPaise) return setErr('Enter the total.')
    if (!members.length) return setErr('Pick who shares this bill.')
    if (sum !== totalPaise) return setErr(`The shares add up to ${money(sum)}, not ${money(totalPaise)}.`)
    let transactionId = bill.transactionId ?? null
    if (asExpense && myShare > 0 && !transactionId) {
      const now = Date.now()
      transactionId = db.put('transactions', { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', amountPaise: myShare, dateMillis: fromIstDate(date), accountId: null, merchantName: title.trim(), categoryId: cat ?? 'other', method: 'OTHER', note: 'My share of a shared bill', confidence: 100, sources: 'MANUAL', createdAt: now, updatedAt: now })
    }
    saveSharedBill(db, { title: title.trim(), groupName: group.trim() || null, dateMillis: fromIstDate(date), totalPaise, paidById: paidBy === ME ? null : paidBy, splitMode: mode, transactionId, note: null, createdAt: bill.createdAt },
      members.map((m, k) => ({ personId: m === ME ? null : m, sharePaise: parts[k] })), bill.uid)
    onClose()
  }
  return <Modal title={bill.uid ? 'Shared bill' : 'Add shared bill'} onClose={onClose} wide>
    {!ppl.length && <p className="err">Add people first (under People on this page).</p>}
    <div className="grid2">
      <Field label="What for"><input autoFocus value={title} onChange={e => setTitle(e.target.value)} placeholder="Dinner, cab, Goa trip hotel…" /></Field>
      <Field label="Group (optional)"><input value={group} onChange={e => setGroup(e.target.value)} placeholder="Goa trip, Flat 4B…" /></Field>
      <Field label="Total (₹)"><input inputMode="decimal" value={total} onChange={e => setTotal(e.target.value)} /></Field>
      <Field label="Date"><input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
      <Field label="Paid by"><select value={paidBy} onChange={e => setPaidBy(e.target.value)}>{ids.map(i => <option key={i} value={i}>{personName(db, i)}</option>)}</select></Field>
      <Field label="Split"><select value={mode} onChange={e => setMode(e.target.value as Mode)}><option value="EQUAL">Equally</option><option value="EXACT">Exact amounts</option><option value="PERCENT">By percent</option><option value="SHARES">By shares (e.g. 2 adults : 1 child)</option></select></Field>
    </div>
    <table className="tbl"><tbody>{ids.map(i => { const k = members.indexOf(i); return <tr key={i}>
      <td><label className="check"><input type="checkbox" checked={inc.has(i)} onChange={e => { const s = new Set(inc); e.target.checked ? s.add(i) : s.delete(i); setInc(s) }} /> {personName(db, i)}</label></td>
      <td>{mode !== 'EQUAL' && inc.has(i) && <input inputMode="decimal" style={{ width: 110 }} placeholder={mode === 'EXACT' ? '₹' : mode === 'PERCENT' ? '%' : 'shares'} value={vals[i] ?? ''} onChange={e => setVals({ ...vals, [i]: e.target.value })} />}</td>
      <td className="r">{k >= 0 ? money(parts[k] ?? 0) : ''}</td></tr> })}</tbody></table>
    <small className={sum === totalPaise ? 'muted' : 'err'}>Shares: {money(sum)} of {money(totalPaise)}</small>
    {!bill.transactionId && myShare > 0 && <div className="row"><label className="check"><input type="checkbox" checked={asExpense} onChange={e => setAsExpense(e.target.checked)} /> Also record my share ({money(myShare)}) as an expense</label>
      {asExpense && <CategorySelect value={cat} onChange={setCat} kinds={['EXPENSE']} allowEmpty={false} />}</div>}
    {paidBy === ME && asExpense && <p className="muted">If you paid the whole bill from your bank, Kosh already has the full amount from the SMS — split that transaction instead of recording your share again.</p>}
    {err && <p className="err">{err}</p>}
    <footer>{bill.uid && <button className="danger" onClick={() => { if (confirm('Delete this shared bill?')) { deleteSharedBill(db, bill.uid); onClose() } }}>Delete</button>}<span className="grow" />
      <button className="primary" onClick={save}>Save</button></footer>
  </Modal>
}
