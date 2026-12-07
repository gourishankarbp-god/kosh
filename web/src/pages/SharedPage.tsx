import { useState } from 'react'
import { useDb } from '../app'
import type { Row } from '../db'
import { fmtDay, fromIstDate, istDate, money, parseRupees } from '../logic'
import { ME, equalShares, groupBalances, membersOf, settlePlan } from '../v2'
import { toast } from '../toast'
import { Card, Empty, Field, Modal, Page } from './ui'

// ====================================================================== Shared bills (who owes whom)
export function Shared({ arg }: { arg?: string }) {
  const db = useDb()
  const groups = db.rows('shared_groups').sort((a, b) => a.archived - b.archived || b.createdAt - a.createdAt)
  const [edit, setEdit] = useState<Row | null>(null)
  const g = arg ? db.get('shared_groups', arg) : undefined
  if (g) return <GroupView g={g} onEdit={() => setEdit(g)} edit={edit} setEdit={setEdit} />
  const mine = (gr: Row) => groupBalances(db.rows('shared_entries').filter(e => e.groupId === gr.uid), membersOf(gr)).get(ME) ?? 0
  return <Page title="Shared bills" actions={<button className="primary" onClick={() => setEdit({ members: ME } as unknown as Row)}>+ New group</button>}>
    <p className="muted">Trips, flatmates, dinners: add who paid and how it is split, and Kosh works out who owes whom with the fewest payments. Your own spending still comes from your accounts as usual.</p>
    {!groups.length ? <Empty>No groups yet.</Empty> : <div className="loans-grid">{groups.map(gr => { const b = mine(gr)
      return <a key={gr.uid} href={'#/shared/' + gr.uid} className="card plain group-card">
        <h3>{gr.name}{gr.archived ? <small className="tag">archived</small> : null}</h3>
        <span className="muted">{membersOf(gr).join(', ')}</span>
        <b className={b > 0 ? 'pos' : b < 0 ? 'neg' : 'muted'}>{b > 0 ? `You get back ${money(b, { paise: false })}` : b < 0 ? `You owe ${money(-b, { paise: false })}` : 'All settled'}</b></a> })}</div>}
    {edit && <GroupEditor g={edit} onClose={() => setEdit(null)} />}
  </Page>
}

function GroupView({ g, onEdit, edit, setEdit }: { g: Row; onEdit: () => void; edit: Row | null; setEdit: (r: Row | null) => void }) {
  const db = useDb(); const members = membersOf(g)
  const entries = db.rows('shared_entries').filter(e => e.groupId === g.uid).sort((a, b) => b.dateMillis - a.dateMillis)
  const net = groupBalances(entries, members); const plan = settlePlan(net)
  const [add, setAdd] = useState<'bill' | 'settle' | null>(null)
  return <Page title={g.name} actions={<><a href="#/shared">← All groups</a><button onClick={onEdit}>Edit group</button><button onClick={() => setAdd('settle')}>Settle up</button><button className="primary" onClick={() => setAdd('bill')}>+ Add bill</button></>}>
    <div className="stats">{members.map(m => { const v = net.get(m) ?? 0
      return <div key={m} className={'stat ' + (v > 0 ? 'pos' : v < 0 ? 'neg' : '')}><span>{m}</span><b>{v === 0 ? 'Settled' : money(Math.abs(v), { paise: false })}</b><small className="muted">{v > 0 ? 'gets back' : v < 0 ? 'owes' : ''}</small></div> })}</div>
    <Card title="To settle everything">{!plan.length ? <Empty>Everyone is square.</Empty> : plan.map((p, i) => <div key={i} className="kv">
      <span><b>{p.from}</b> pays <b>{p.to}</b></span><span>{money(p.amountPaise, { paise: false })} <button className="link" onClick={() => {
        db.put('shared_entries', { groupId: g.uid, dateMillis: Date.now(), description: 'Settle up', paidBy: p.from, amountPaise: p.amountPaise, shares: '{}', isSettlement: 1, settleTo: p.to, transactionId: null, createdAt: Date.now() })
        toast(`Recorded: ${p.from} paid ${p.to}`) }}>mark paid</button></span></div>)}</Card>
    <Card title="Bills & payments">{!entries.length ? <Empty>No bills yet.</Empty> : <table className="tbl"><tbody>{entries.map(e => <tr key={e.uid}>
      <td>{fmtDay(e.dateMillis)}</td>
      <td>{e.isSettlement ? <>{e.paidBy} paid {e.settleTo}</> : <>{e.description}<br /><small className="muted">{e.paidBy} paid · {Object.entries<number>(JSON.parse(e.shares || '{}')).map(([m, v]) => `${m} ${money(v, { paise: false })}`).join(', ')}</small></>}</td>
      <td className="r">{money(e.amountPaise)}</td>
      <td><button className="link" onClick={() => { if (confirm('Delete this entry?')) db.remove('shared_entries', e.uid) }}>delete</button></td></tr>)}</tbody></table>}</Card>
    {add && <EntryEditor g={g} settle={add === 'settle'} onClose={() => setAdd(null)} />}
    {edit && <GroupEditor g={edit} onClose={() => setEdit(null)} />}
  </Page>
}

function GroupEditor({ g, onClose }: { g: Row; onClose: () => void }) {
  const db = useDb()
  const [name, setName] = useState(g.name ?? ''); const [others, setOthers] = useState(membersOf(g).filter(m => m !== ME).join(', '))
  const save = () => {
    const list = [ME, ...others.split(',').map(s => s.trim()).filter(s => s && s.toLowerCase() !== 'you')]
    db.put('shared_groups', { name: name.trim(), members: [...new Set(list)].join('|'), archived: g.archived ?? 0, createdAt: g.createdAt ?? Date.now() }, g.uid); onClose()
  }
  return <Modal title={g.uid ? 'Edit group' : 'New group'} onClose={onClose}>
    <Field label="Group name"><input value={name} onChange={e => setName(e.target.value)} placeholder="Goa trip, Flat 302…" autoFocus /></Field>
    <Field label="Other people (comma separated)"><input value={others} onChange={e => setOthers(e.target.value)} placeholder="Ravi, Anil, Meera" /></Field>
    <footer>{g.uid && <><button className="danger" onClick={() => { if (confirm('Delete this group and its bills?')) { db.rows('shared_entries').filter(e => e.groupId === g.uid).forEach(e => db.remove('shared_entries', e.uid)); db.remove('shared_groups', g.uid); location.hash = '/shared'; onClose() } }}>Delete</button>
      <button onClick={() => { db.put('shared_groups', { archived: g.archived ? 0 : 1 }, g.uid); onClose() }}>{g.archived ? 'Unarchive' : 'Archive'}</button></>}
      <span className="grow" /><button className="primary" disabled={!name.trim() || !others.trim()} onClick={save}>Save</button></footer>
  </Modal>
}

function EntryEditor({ g, settle, onClose }: { g: Row; settle: boolean; onClose: () => void }) {
  const db = useDb(); const members = membersOf(g)
  const [desc, setDesc] = useState(''); const [amt, setAmt] = useState(''); const [date, setDate] = useState(istDate(Date.now()))
  const [paidBy, setPaidBy] = useState(ME); const [to, setTo] = useState(members.find(m => m !== ME) ?? ME)
  const [inSplit, setIn] = useState<Set<string>>(new Set(members)); const [custom, setCustom] = useState<Record<string, string>>({}); const [mode, setMode] = useState<'equal' | 'amounts'>('equal')
  const total = parseRupees(amt) ?? 0
  const shares: Record<string, number> = mode === 'equal' ? (inSplit.size ? equalShares([...inSplit], total) : {}) : Object.fromEntries(members.map(m => [m, parseRupees(custom[m] ?? '') ?? 0]).filter(([, v]) => (v as number) > 0))
  const sum = Object.values(shares).reduce((a, b) => a + b, 0)
  const ok = total > 0 && (settle ? paidBy !== to : sum === total && (mode === 'amounts' || inSplit.size > 0) && desc.trim())
  return <Modal title={settle ? 'Record a settle-up' : 'Add a bill'} onClose={onClose}>
    <div className="grid2">
      {!settle && <Field label="What for"><input value={desc} onChange={e => setDesc(e.target.value)} autoFocus /></Field>}
      <Field label="Amount (₹)"><input inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} /></Field>
      <Field label="Date"><input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
      <Field label={settle ? 'Who paid' : 'Paid by'}><select value={paidBy} onChange={e => setPaidBy(e.target.value)}>{members.map(m => <option key={m}>{m}</option>)}</select></Field>
      {settle && <Field label="To"><select value={to} onChange={e => setTo(e.target.value)}>{members.map(m => <option key={m}>{m}</option>)}</select></Field>}
    </div>
    {!settle && <div className="splits"><div className="seg small">{(['equal', 'amounts'] as const).map(k => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{k === 'equal' ? 'Split equally' : 'By amounts'}</button>)}</div>
      {members.map(m => <div key={m} className="row">{mode === 'equal'
        ? <label className="check"><input type="checkbox" checked={inSplit.has(m)} onChange={e => { const s = new Set(inSplit); e.target.checked ? s.add(m) : s.delete(m); setIn(s) }} /> {m} <small className="muted">{shares[m] ? money(shares[m]) : ''}</small></label>
        : <><span className="grow">{m}</span><input inputMode="decimal" placeholder="₹" value={custom[m] ?? ''} onChange={e => setCustom({ ...custom, [m]: e.target.value })} /></>}</div>)}
      {mode === 'amounts' && <small className={sum === total ? 'muted' : 'err'}>Shares: {money(sum)} of {money(total)}</small>}</div>}
    <footer><span className="grow" /><button className="primary" disabled={!ok} onClick={() => {
      db.put('shared_entries', { groupId: g.uid, dateMillis: fromIstDate(date), description: settle ? 'Settle up' : desc.trim(), paidBy, amountPaise: total, shares: settle ? '{}' : JSON.stringify(shares), isSettlement: settle ? 1 : 0, settleTo: settle ? to : null, transactionId: null, createdAt: Date.now() })
      onClose() }}>Save</button></footer>
  </Modal>
}
