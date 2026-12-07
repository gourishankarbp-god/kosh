import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useApp, useDb, go } from '../app'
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
import { investmentReturns } from '../v2'
// ====================================================================== LIC, insurance, bonds, FD/RD
export function Policies({ arg }: { arg?: string }) {
  const db = useDb(); const { sync } = useApp()
  const [edit, setEdit] = useState<any>(null); const [pay, setPay] = useState(false); const [amt, setAmt] = useState(''); const [date, setDate] = useState(istDate(Date.now())); const [msg, setMsg] = useState('')
  const list = db.rows('investments').sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  if (arg) {
    const i = db.get('investments', arg); if (!i) return <Page title="Policy"><Empty>Not found.</Empty></Page>
    const hist = investmentHistory(db, arg); const paid = hist.filter(e => e.kind !== 'WITHDRAWAL').reduce((s, e) => s + e.amountPaise, 0)
    const docs = db.rows('documents').filter(d => d.investmentId === arg)
    const due = i.status === 'ACTIVE' && i.installmentPaise ? nextDue(i.startDate, i.frequency, istDate(Date.now())) : null
    const open = async (d: Row) => { setMsg('Downloading…'); try { const b = await db.downloadDocument(sync.store, d.fileKey); if (!b) return setMsg('Not in Drive yet — open sync on the phone once.'); const u = URL.createObjectURL(new Blob([b], { type: d.mime })); window.open(u, '_blank'); setMsg('') } catch (e: any) { setMsg(e.message) } }
    const upload = async (file: File) => { setMsg('Uploading (encrypted)…'); try { const key = crypto.randomUUID(); await db.uploadDocument(sync.store, key, new Uint8Array(await file.arrayBuffer())); db.put('documents', { investmentId: arg, name: file.name, mime: file.type || 'application/octet-stream', sizeBytes: file.size, fileKey: key, addedAt: Date.now() }); setMsg('Uploaded.') } catch (e: any) { setMsg(e.message) } }
    return <Page title={i.name} actions={<><a href="#/policies">← All</a><button onClick={() => setEdit(i)}>Edit</button><button className="primary" onClick={() => { setPay(true); setAmt(i.installmentPaise ? String(i.installmentPaise / 100) : '') }}>+ Record payment</button></>}>
      <div className="stats"><Stat label={PLAN_KINDS[i.kind] ?? i.kind} value={i.status === 'ACTIVE' ? 'Active' : i.status} /><Stat label="Paid so far" value={money(paid, { paise: false })} />
        {i.installmentPaise && <Stat label={`Premium / instalment (${String(i.frequency).toLowerCase()})`} value={money(i.installmentPaise, { paise: false })} />}{due && <Stat label="Next due" value={fmtDay(fromIstDate(due))} />}
        {i.sumAssuredPaise && <Stat label="Sum assured" value={compact(i.sumAssuredPaise)} />}{i.maturityDate && <Stat label="Matures" value={fmtDay(fromIstDate(i.maturityDate))} />}</div>
      {(() => { const r = investmentReturns(db, i); const pct = (v: number | null) => v == null ? '—' : (v * 100).toFixed(2) + '%'
        return r && (r.xirr != null || r.cagr != null) && <Card title="Return"><div className="stats"><Stat label="XIRR (yearly)" value={pct(r.xirr)} /><Stat label="CAGR" value={pct(r.cagr)} /><Stat label="Paid in" value={money(r.paid, { paise: false })} /><Stat label="Back / at maturity" value={money(r.received, { paise: false })} /></div>
          <small className="muted">{r.basis}. Kosh does not track market values.</small></Card> })()}
      <Card title="Payment history" actions={<button onClick={() => downloadText(`${i.name}-payments.csv`, ['Date,Kind,Amount,Note', ...hist.map(e => [istDate(e.dateMillis), e.kind, (e.amountPaise / 100).toFixed(2), e.note].map(csvEscape).join(','))].join('\n'))}>Export</button>}>
        {!hist.length ? <Empty>No payments yet. Payments matched from bank messages appear here automatically.</Empty> :
          <table className="tbl"><tbody>{hist.map(e => <tr key={e.uid}><td>{fmtDay(e.dateMillis)}</td><td>{e.kind.toLowerCase()}</td><td>{e.note}</td><td className="r">{money(e.amountPaise)}</td><td className="r"><button className="link" onClick={() => db.remove('investment_entries', e.uid)}>remove</button></td></tr>)}</tbody></table>}</Card>
      <Card title="Documents" actions={<label className="btn">Upload<input type="file" hidden onChange={e => e.target.files?.[0] && upload(e.target.files[0])} /></label>}>
        {!docs.length ? <Empty>Policy bond, receipts, certificates — stored encrypted in your Drive.</Empty> : docs.map(d => <div key={d.uid} className="kv"><button className="link" onClick={() => open(d)}>{d.name}</button><small>{Math.ceil(d.sizeBytes / 1024)} KB · {fmtDay(d.addedAt)}</small></div>)}
        {msg && <p className="muted">{msg}</p>}</Card>
      {pay && <Modal title="Record payment" onClose={() => setPay(false)}>
        <Field label="Amount (₹)"><input value={amt} onChange={e => setAmt(e.target.value)} /></Field><Field label="Date"><input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
        <footer><span className="grow" /><button className="primary" onClick={() => { const p = parseRupees(amt); if (p) db.put('investment_entries', { investmentId: arg, kind: 'CONTRIBUTION', amountPaise: p, dateMillis: fromIstDate(date), note: 'Added on web' }); setPay(false) }}>Save</button></footer></Modal>}
      {edit && <PolicyEditor p={edit} onClose={() => setEdit(null)} />}
    </Page>
  }
  return <Page title="LIC, insurance & deposits" actions={<button className="primary" onClick={() => setEdit({ kind: 'LIC', frequency: 'YEARLY', status: 'ACTIVE', startDate: istDate(Date.now()), matchKeywords: '' })}>+ Add</button>}>
    <p className="muted">Kosh records what you pay (premiums, bond instalments, deposits) — not market value or returns.</p>
    {!list.length ? <Empty>Add your LIC policies, insurance, bonds and any new FD or RD.</Empty> :
      <Card><table className="tbl"><thead><tr><th>Name</th><th>Kind</th><th>Status</th><th className="r">Paid so far</th></tr></thead><tbody>{list.map(i => <tr key={i.uid} className="click" onClick={() => go('policies/' + i.uid)}>
        <td>{i.name}</td><td>{PLAN_KINDS[i.kind] ?? i.kind}</td><td>{i.status.toLowerCase()}</td><td className="r">{money(investmentHistory(db, i.uid).filter(e => e.kind !== 'WITHDRAWAL').reduce((s, e) => s + e.amountPaise, 0), { paise: false })}</td></tr>)}</tbody></table></Card>}
    {edit && <PolicyEditor p={edit} onClose={() => setEdit(null)} />}
  </Page>
}
function PolicyEditor({ p, onClose }: { p: any; onClose: () => void }) {
  const db = useDb(); const [x, setX] = useState<any>({ ...p, inst: p.installmentPaise ? p.installmentPaise / 100 : '', sa: p.sumAssuredPaise ? p.sumAssuredPaise / 100 : '', mat: p.maturityAmountPaise ? p.maturityAmountPaise / 100 : '' })
  const s = (k: string) => (e: any) => setX({ ...x, [k]: e.target.value })
  return <Modal title={p.uid ? 'Edit' : 'Add policy or deposit'} onClose={onClose} wide>
    <div className="grid2">
      <Field label="Kind"><select value={x.kind} onChange={s('kind')}>{Object.entries(PLAN_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}{!PLAN_KINDS[x.kind] && <option value={x.kind}>{x.kind}</option>}</select></Field>
      <Field label="Name"><input value={x.name ?? ''} onChange={s('name')} placeholder="LIC Jeevan Anand" /></Field>
      <Field label="Insurer / bank / issuer"><input value={x.institution ?? ''} onChange={s('institution')} /></Field>
      <Field label="Policy/account no. — last 4 only"><input maxLength={4} value={x.refLast4 ?? ''} onChange={e => setX({ ...x, refLast4: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Start date"><input type="date" value={x.startDate} onChange={s('startDate')} /></Field>
      <Field label="Maturity / end date"><input type="date" value={x.maturityDate ?? ''} onChange={s('maturityDate')} /></Field>
      <Field label="Premium / instalment (₹)"><input value={x.inst} onChange={s('inst')} /></Field>
      <Field label="Paid every"><select value={x.frequency} onChange={s('frequency')}>{FREQUENCIES.map(f => <option key={f}>{f}</option>)}</select></Field>
      <Field label="Sum assured (₹)"><input value={x.sa} onChange={s('sa')} /></Field>
      <Field label="Maturity amount (₹)"><input value={x.mat} onChange={s('mat')} /></Field>
      <Field label="Interest rate % (FD/RD/bond)"><input value={x.ratePercent ?? ''} onChange={s('ratePercent')} /></Field>
      <Field label="Status"><select value={x.status} onChange={s('status')}><option>ACTIVE</option><option>MATURED</option><option>CLOSED</option><option>LAPSED</option></select></Field>
    </div>
    <Field label="Words that identify its payments in bank messages (comma separated)"><input value={x.matchKeywords ?? ''} onChange={s('matchKeywords')} placeholder="LIC, 4821" /></Field>
    <footer>{p.uid && <button className="danger" onClick={() => { if (confirm('Delete this and its payment history?')) { investmentHistory(db, p.uid).forEach(e => db.remove('investment_entries', e.uid)); db.remove('investments', p.uid); onClose(); go('policies') } }}>Delete</button>}<span className="grow" />
      <button className="primary" disabled={!x.name} onClick={() => { const { inst, sa, mat, ...r } = x; db.put('investments', { ...r, installmentPaise: parseRupees(String(inst)), sumAssuredPaise: parseRupees(String(sa)), maturityAmountPaise: parseRupees(String(mat)), ratePercent: x.ratePercent ? Number(x.ratePercent) : null, maturityDate: x.maturityDate || null }, p.uid); onClose() }}>Save</button></footer>
  </Modal>
}

