import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useApp, useDb, go, useHide } from '../app'
import { liquidityOf, cardProfiles } from '../metrics'
import { CardDetails } from '../intel'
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
import { linkToLoan, suggestLoan } from '../v2'
// ====================================================================== Transactions (search & filters)
export function Transactions() {
  const db = useDb()
  const [f, setF] = useState({ from: istDate(fromIstDate(addMonths(thisMonth(), -2) + '-01')), to: istDate(Date.now()), q: '', min: '', max: '', category: null as string | null, account: null as string | null, method: '', type: '', status: '' })
  const [adding, setAdding] = useState(false)
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }))
  const cats = categories(db)
  const list = useMemo(() => {
    const [a, b] = [fromIstDate(f.from, 0), fromIstDate(f.to, 0) + 86_400_000 - 1]
    const q = f.q.toLowerCase(); const min = parseRupees(f.min); const max = parseRupees(f.max)
    return txns(db).filter(t => t.dateMillis >= a && t.dateMillis <= b && (!f.type || t.type === f.type) && (!f.method || t.method === f.method) &&
      (f.status ? t.status === f.status : t.status !== 'REJECTED') && (!f.account || t.accountId === f.account || t.toAccountId === f.account) &&
      (!f.category || t.categoryId === f.category || cats.get(t.categoryId ?? '')?.parentId === f.category) &&
      (min == null || t.amountPaise >= min) && (max == null || t.amountPaise <= max) &&
      (!q || [t.merchantName, t.note, t.reference, t.categoryId].some(x => x?.toLowerCase().includes(q))))
      .sort((x, y) => y.dateMillis - x.dateMillis)
  }, [db.version, f])
  const tot = totals(list)
  const exportCsv = () => downloadText(`kosh-transactions-${f.from}-to-${f.to}.csv`, ['Date,Type,Status,Amount,Merchant,Category,Account,To account,Method,Reference,Note',
    ...list.map(t => [istDate(t.dateMillis), t.type, t.status, (t.amountPaise / 100).toFixed(2), t.merchantName, categoryPath(t.categoryId, cats), accountLabel(db, t.accountId), t.toAccountId ? accountLabel(db, t.toAccountId) : '', t.method, t.reference, t.note].map(csvEscape).join(','))].join('\n'))
  return <Page title="Transactions" actions={<><button onClick={exportCsv}>Export CSV</button><button className="primary" onClick={() => setAdding(true)}>+ Add</button></>}>
    <div className="filters">
      <Field label="From"><input type="date" value={f.from} onChange={e => set({ from: e.target.value })} /></Field>
      <Field label="To"><input type="date" value={f.to} onChange={e => set({ to: e.target.value })} /></Field>
      <Field label="Search merchant, note, reference"><input data-search value={f.q} onChange={e => set({ q: e.target.value })} placeholder="e.g. swiggy" /></Field>
      <Field label="Min ₹"><input inputMode="decimal" value={f.min} onChange={e => set({ min: e.target.value })} /></Field>
      <Field label="Max ₹"><input inputMode="decimal" value={f.max} onChange={e => set({ max: e.target.value })} /></Field>
      <Field label="Category"><CategorySelect value={f.category} onChange={v => set({ category: v })} /></Field>
      <Field label="Account"><AccountSelect value={f.account} onChange={v => set({ account: v })} empty="All accounts" /></Field>
      <Field label="Method"><select value={f.method} onChange={e => set({ method: e.target.value })}><option value="">All</option>{METHODS.map(m => <option key={m}>{m}</option>)}</select></Field>
      <Field label="Type"><select value={f.type} onChange={e => set({ type: e.target.value })}><option value="">All</option>{TYPES.map(m => <option key={m} value={m}>{typeLabel(m)}</option>)}</select></Field>
      <Field label="Status"><select value={f.status} onChange={e => set({ status: e.target.value })}><option value="">All but rejected</option>{['POSTED', ...REVIEW_STATUSES, 'REJECTED'].map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}</select></Field>
    </div>
    <p className="muted">{list.length} transactions · spent {money(tot.expense)} · income {money(tot.income)} · invested {money(tot.invested)} (saved ones only). Older than {monthLabel(firstKeptMonth())}: see Archive.</p>
    <Card><TxnTable list={list} /></Card>
    {adding && <TxnEditor onClose={() => setAdding(false)} />}
  </Page>
}

// ====================================================================== Review
export function Review() {
  const db = useDb()
  const all = txns(db).filter(t => REVIEW_STATUSES.includes(t.status)).sort((a, b) => b.dateMillis - a.dateMillis)
  const dups = all.filter(t => t.status === 'SUSPECTED_DUPLICATE' && t.linkedTxnId && db.get<Txn>('transactions', t.linkedTxnId))
  const list = all.filter(t => !dups.includes(t))
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  const cats = categories(db)
  const setStatus = (ids: string[], status: string) => { ids.forEach(id => { db.put('transactions', { status, updatedAt: Date.now() }, id); db.put('audit_log', { transactionId: id, at: Date.now(), action: 'STATUS_' + status, before: null, after: null }) }); setSel(new Set()) }
  return <Page title="Review" actions={sel.size > 0 && <><button onClick={() => setStatus([...sel], 'REJECTED')}>Reject {sel.size}</button><button className="primary" onClick={() => setStatus([...sel], 'POSTED')}>Approve {sel.size}</button></>}>
    <p className="muted">"Check" = 80–94% confident, "Review" = below 80% or read by AI, "Duplicate?" = may be a copy of another entry. None of these count in totals until approved.</p>
    {dups.length > 0 && <Card title={`Possible duplicates (${dups.length})`}>
      <p className="muted">Each pair was captured twice — for example by SMS and again from a statement. Merge keeps one entry with both sources.</p>
      {dups.map(d => { const o = db.get<Txn>('transactions', d.linkedTxnId!)!; const row = (x: Txn) => <div className="dupcol">
        <div className={'amt big ' + x.type}>{sign(x)}{money(x.amountPaise)}</div><div>{fmtDay(x.dateMillis)} · {accountLabel(db, x.accountId)}</div>
        <div>{x.merchantName ?? '—'}</div><small className="muted">{x.sources.toLowerCase().replace(/,/g, ' + ')}{x.reference ? ' · ref ' + x.reference : ''}</small></div>
        return <div key={d.uid} className="dup"><div><small className="muted">New</small>{row(d)}</div><div><small className="muted">Already saved</small>{row(o)}</div>
          <div className="dupact">
            <button className="primary" onClick={() => mergeDuplicate(d, o)}>Merge</button>
            <button onClick={() => setStatus([d.uid], 'POSTED')}>Keep both</button>
            <button className="link" onClick={() => setStatus([d.uid], 'REJECTED')}>Discard new</button></div></div> })}
    </Card>}
    {!list.length ? (!dups.length && <Empty>Nothing to review. 🎉</Empty>) : <Card>
      <table className="tbl"><thead><tr><th><input type="checkbox" checked={sel.size === list.length} onChange={e => setSel(e.target.checked ? new Set(list.map(t => t.uid)) : new Set())} /></th><th>Date</th><th>Merchant</th><th>Category</th><th>Why</th><th className="r">Amount</th><th /></tr></thead>
        <tbody>{list.map(t => <tr key={t.uid}>
          <td><input type="checkbox" checked={sel.has(t.uid)} onChange={e => { const s = new Set(sel); e.target.checked ? s.add(t.uid) : s.delete(t.uid); setSel(s) }} /></td>
          <td>{fmtDay(t.dateMillis)}</td><td>{t.merchantName ?? '—'}<br /><small className="muted">{accountLabel(db, t.accountId)}</small></td><td>{categoryPath(t.categoryId, cats)}</td>
          <td><span className={'pill ' + t.status}>{statusLabel(t.status)}</span> <small>{t.confidence}%</small>{t.linkedTxnId && <small> · see {fmtDay(db.get<Txn>('transactions', t.linkedTxnId)?.dateMillis ?? 0)}</small>}
            {(() => { const l = suggestLoan(db, t); return l && <div><button className="chip" onClick={() => { linkToLoan(db, t.uid, l.uid); setStatus([t.uid], 'POSTED') }}>{l.bank === 'Borrowed' ? 'Repayment to' : 'Money from'} {l.name.replace(/^(Lent|Borrowed) · /, '')}? Link</button></div> })()}</td>
          <td className={'r amt ' + t.type}>{sign(t)}{money(t.amountPaise)}</td>
          <td className="nowrap"><button onClick={() => setStatus([t.uid], 'POSTED')}>{t.status === 'SUSPECTED_DUPLICATE' ? 'Keep both' : 'Approve'}</button> <button onClick={() => setOpen(t.uid)}>Edit</button> <button className="link" onClick={() => setStatus([t.uid], 'REJECTED')}>Reject</button></td>
        </tr>)}</tbody></table></Card>}
    {open && <TxnEditor uid={open} onClose={() => setOpen(null)} />}
  </Page>
  /** Same as the phone's "confirm duplicate": the new entry is rejected and its source is added to the one already saved. */
  function mergeDuplicate(dup: Txn, orig: Txn) {
    const now = Date.now()
    const merged = { sources: [...new Set([...orig.sources.split(','), ...dup.sources.split(',')])].join(','), reference: orig.reference ?? dup.reference, updatedAt: now }
    db.put('transactions', merged, orig.uid)
    db.put('audit_log', { transactionId: orig.uid, at: now, action: 'MERGED', before: JSON.stringify(orig), after: JSON.stringify({ ...orig, ...merged }) })
    db.rows('raw_messages').filter(r => r.transactionId === dup.uid).forEach(r => db.put('raw_messages', { transactionId: orig.uid, outcome: 'MERGED' }, r.uid))
    setStatus([dup.uid], 'REJECTED')
  }
}

// ====================================================================== Accounts
export function Accounts({ arg }: { arg?: string }) {
  const db = useDb(); const f = flows(db)
  const [edit, setEdit] = useState<Partial<Account> | null>(null)
  const [fix, setFix] = useState<Account | null>(null)
  const { hide } = useHide(); const m = (p: number) => hide ? '₹ ••••' : money(p); const liq = liquidityOf(db)
  const [card, setCard] = useState<Account | null>(null); const profs = cardProfiles(db)
  if (arg) {
    const a = db.get<Account>('accounts', arg)
    if (!a) return <Page title="Account"><Empty>Not found.</Empty></Page>
    const list = txns(db).filter(t => (t.accountId === arg || t.toAccountId === arg) && t.status !== 'REJECTED').sort((x, y) => y.dateMillis - x.dateMillis)
    return <Page title={a.name} actions={<><a href="#/accounts">← All accounts</a><button className="primary" onClick={() => setFix(a)}>Correct balance</button></>}>
      <div className="stats"><Stat label={a.kind === 'CARD' ? 'Outstanding' : 'Balance'} value={money(a.kind === 'CARD' ? -balanceOf(a, f) : balanceOf(a, f))} /><Stat label="Opening balance" value={money(a.openingBalancePaise)} /></div>
      <Card><TxnTable list={list} /></Card>
      {fix && <BalanceFixer a={fix} onClose={() => setFix(null)} />}</Page>
  }
  const list = accounts(db); const cards = debitCards(db)
  return <Page title="Accounts" actions={<button className="primary" onClick={() => setEdit({ kind: 'BANK', openingBalancePaise: 0 })}>+ Add account</button>}>
    <p className="muted">Balances = opening balance + money in − money out from saved transactions. Transfers (ATM withdrawals, card bill payments) move money between accounts and are not spending or income.</p>
    <div className="stats"><Stat label="Available money" value={m(liq.available)} tone="pos" /><Stat label="In banks" value={m(liq.bank)} /><Stat label="Cash & wallets" value={m(liq.cash + liq.wallet)} /><Stat label="Credit cards owed (not subtracted)" value={m(liq.cardOutstanding)} tone="neg" /></div>
    <Card><table className="tbl"><thead><tr><th>Account</th><th>Type</th><th className="r">Balance / owed</th><th /></tr></thead>
      <tbody>{list.map(a => <tr key={a.uid}><td><a href={'#/accounts/' + a.uid}>{a.name}</a></td><td>{({ BANK: 'Bank', CARD: 'Credit card', CASH: 'Cash', WALLET: 'Wallet' } as any)[a.kind] ?? a.kind}</td>
        <td className="r">{a.kind === 'CARD' ? `${m(-balanceOf(a, f))} owed` : m(balanceOf(a, f))}</td><td className="r nowrap">{a.kind === 'CARD' && <><button onClick={() => setCard(a)}>Card details</button> </>}<button onClick={() => setFix(a)}>Correct balance</button> <button className="link" onClick={() => setEdit(a)}>Edit</button></td></tr>)}</tbody></table>
      {list.some(a => a.kind === 'CARD') && <p className="muted">{list.filter(a => a.kind === 'CARD').map(a => { const p = profs.get(a.uid); return `${a.name}: ${p?.creditLimitPaise ? 'limit ' + m(p.creditLimitPaise) : 'no limit entered'}${p?.dueDate ? ' · due ' + fmtDay(fromIstDate(p.dueDate)) + (p.totalDuePaise ? ' (' + m(p.totalDuePaise) + ')' : '') : ''}` }).join(' · ')}</p>}</Card>
    <Card title="Debit cards" actions={<button onClick={() => setEdit({ kind: 'WALLET', bank: 'debit:', openingBalancePaise: 0 })}>+ Add debit card</button>}>
      {cards.length ? <table className="tbl"><tbody>{cards.map(c => { const l = debitCardLink(db, c); return <tr key={c.uid}><td>{c.name}</td>
        <td>{l ? <>spends are charged to <b>{l.name}</b></> : <span className="err">not linked to a bank account</span>}</td><td className="r"><button className="link" onClick={() => setEdit(c)}>Edit</button></td></tr> })}</tbody></table>
        : <Empty>No debit cards yet. A debit card holds no money of its own: pick it when adding a transaction and the amount comes out of the bank account you link it to.</Empty>}
    </Card>
    {edit && <AccountEditor a={edit} onClose={() => setEdit(null)} />}
    {fix && <BalanceFixer a={fix} onClose={() => setFix(null)} />}
    {card && <CardDetails a={card} onClose={() => setCard(null)} />}
  </Page>
}
/**
 * Fixes a balance (or a card's amount owed) that does not match the bank. Default: records the
 * difference as a "Balance adjustment" transfer dated today, so past months stay as they were and
 * nothing is counted as income or spending. Alternative: change the opening balance instead.
 */
function BalanceFixer({ a, onClose }: { a: Account; onClose: () => void }) {
  const db = useDb(); const f = flows(db)
  const card = a.kind === 'CARD'
  const recorded = card ? -balanceOf(a, f) : balanceOf(a, f)
  const [actual, setActual] = useState(String(recorded / 100)); const [date, setDate] = useState(istDate(Date.now()))
  const [how, setHow] = useState<'adjust' | 'opening'>('adjust'); const [note, setNote] = useState('')
  const val = Math.round(Number(actual.replace(/[,₹\s]/g, '')) * 100)
  const ok = actual.trim() !== '' && isFinite(val)
  const diffBalance = ok ? (card ? -val : val) - balanceOf(a, f) : 0
  const save = () => {
    if (!ok || diffBalance === 0) return onClose()
    const now = Date.now()
    if (how === 'opening') db.put('accounts', { openingBalancePaise: a.openingBalancePaise + diffBalance }, a.uid)
    else {
      const t = { type: 'TRANSFER', direction: diffBalance > 0 ? 'CREDIT' : 'DEBIT', status: 'POSTED', amountPaise: Math.abs(diffBalance), dateMillis: fromIstDate(date),
        accountId: a.uid, accountLast4: a.last4, categoryId: 'transfers.adjust', method: 'OTHER', merchantName: 'Balance adjustment',
        note: note || (card ? 'Amount owed corrected to match the card statement' : 'Balance corrected to match the bank'), sources: 'MANUAL', confidence: 100, createdAt: now, updatedAt: now }
      const id = db.put('transactions', t)
      db.put('audit_log', { transactionId: id, at: now, action: 'CREATED', before: null, after: JSON.stringify(t) })
    }
    onClose()
  }
  return <Modal title={`Correct ${card ? 'amount owed' : 'balance'} · ${a.name}`} onClose={onClose}>
    <p>Kosh shows <b>{money(recorded)}</b>{card ? ' owed' : ''}. Enter what your {card ? 'card statement or app shows as outstanding' : 'bank shows'} right now.</p>
    <Field label={card ? 'Actual amount owed (₹)' : 'Actual balance (₹)'}><input autoFocus inputMode="decimal" value={actual} onChange={e => setActual(e.target.value)} /></Field>
    {ok && diffBalance !== 0 && <p className="muted">Difference: {money(Math.abs(diffBalance))} {card ? (diffBalance > 0 ? 'less owed' : 'more owed') : (diffBalance > 0 ? 'more in the account' : 'less in the account')}.</p>}
    <label className="check"><input type="radio" checked={how === 'adjust'} onChange={() => setHow('adjust')} /> Record the difference as a balance adjustment (recommended — keeps past months unchanged; not counted as income or spending)</label>
    {how === 'adjust' && <div className="grid2"><Field label="Date"><input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field><Field label="Note (optional)"><input value={note} onChange={e => setNote(e.target.value)} /></Field></div>}
    <label className="check"><input type="radio" checked={how === 'opening'} onChange={() => setHow('opening')} /> Change the opening balance instead (use if the starting figure was wrong)</label>
    <p className="muted">Saved here, this reaches your phone at its next sync.</p>
    <footer><span className="grow" /><button className="primary" disabled={!ok} onClick={save}>Save</button></footer>
  </Modal>
}

function AccountEditor({ a, onClose }: { a: Partial<Account>; onClose: () => void }) {
  const db = useDb()
  const debit = isDebitCard(a as Account) || a.bank === 'debit:'
  const [x, setX] = useState<Partial<Account>>({ ...a, kind: debit ? 'DEBIT' : a.kind }); const [ob, setOb] = useState(String((a.kind === 'CARD' ? -1 : 1) * (a.openingBalancePaise ?? 0) / 100))
  const [link, setLink] = useState<string | null>(debit && a.bank !== 'debit:' ? a.bank!.slice('debit:'.length) : null)
  const [last4, setLast4] = useState('')
  if (x.kind === 'DEBIT') {
    const bank = link ? db.get<Account>('accounts', link) : undefined
    const name = (x.name ?? '').trim() || (bank ? `${bank.name.replace(/\s*••\d+$/, '')} debit card${last4 ? ' ••' + last4 : ''}` : '')
    return <Modal title={a.uid ? 'Edit debit card' : 'Add debit card'} onClose={onClose}>
      <Field label="Type"><select value="DEBIT" onChange={e => setX({ ...x, kind: e.target.value })}><option value="BANK">Bank account</option><option value="DEBIT">Debit card</option><option value="CARD">Credit card</option><option value="WALLET">Wallet</option><option value="CASH">Cash</option></select></Field>
      <Field label="Linked bank account (payments come out of this account)"><AccountSelect kinds={['BANK']} empty="Choose a bank account" value={link} onChange={setLink} /></Field>
      <Field label="Last 4 digits of the card (optional, only these are stored)"><input maxLength={4} value={last4} onChange={e => setLast4(e.target.value.replace(/\D/g, ''))} /></Field>
      <Field label="Name (optional)"><input value={x.name ?? ''} onChange={e => setX({ ...x, name: e.target.value })} placeholder={name || 'HDFC debit card ••1234'} /></Field>
      <p className="muted">A debit card holds no money of its own. When you pick it on a transaction, the amount is taken from the linked bank account.</p>
      <footer>{a.uid && <button className="danger" onClick={() => { db.put('accounts', { archived: 1 }, a.uid); onClose() }}>Remove card</button>}<span className="grow" />
        <button className="primary" disabled={!link || !name} onClick={() => { db.put('accounts', { name, kind: 'WALLET', bank: 'debit:' + link, last4: null, openingBalancePaise: 0, archived: 0 }, a.uid); onClose() }}>Save</button></footer>
    </Modal>
  }
  return <Modal title={a.uid ? 'Edit account' : 'Add account'} onClose={onClose}>
    <Field label="Name"><input value={x.name ?? ''} onChange={e => setX({ ...x, name: e.target.value })} placeholder="HDFC ••4821" /></Field>
    <Field label="Type"><select value={x.kind} onChange={e => setX({ ...x, kind: e.target.value })}><option value="BANK">Bank account</option><option value="DEBIT">Debit card</option><option value="CARD">Credit card</option><option value="WALLET">Wallet</option><option value="CASH">Cash</option></select></Field>
    <Field label="Bank"><input value={x.bank ?? ''} onChange={e => setX({ ...x, bank: e.target.value || null })} /></Field>
    <Field label="Last 4 digits (only these are stored)"><input maxLength={4} value={x.last4 ?? ''} onChange={e => setX({ ...x, last4: e.target.value.replace(/\D/g, '') || null })} /></Field>
    <Field label={x.kind === 'CARD' ? 'Amount owed when you started using Kosh (₹)' : 'Opening balance when you started using Kosh (₹)'}><input value={ob} onChange={e => setOb(e.target.value)} /></Field>
    <footer>{a.uid && <button className="danger" onClick={() => { db.put('accounts', { archived: 1 }, a.uid); onClose() }}>Hide account</button>}<span className="grow" />
      <button className="primary" disabled={!x.name} onClick={() => { db.put('accounts', { ...x, openingBalancePaise: (x.kind === 'CARD' ? -1 : 1) * Math.round(Number(ob.replace(/[,₹\s]/g, '') || 0) * 100), archived: 0 }, a.uid); onClose() }}>Save</button></footer>
  </Modal>
}

// ====================================================================== Cash
export function Cash() {
  const db = useDb(); const cash = cashAccount(db); const f = flows(db); const cats = categories(db)
  const [form, setForm] = useState<null | 'atm' | 'spend' | 'deposit'>(null)
  const [amt, setAmt] = useState(''); const [bank, setBank] = useState<string | null>(null); const [cat, setCat] = useState<string | null>('other'); const [note, setNote] = useState(''); const [date, setDate] = useState(istDate(Date.now()))
  if (!cash) return <Page title="Cash"><Empty>The Cash account arrives from your phone after the first sync.</Empty></Page>
  const list = txns(db).filter(t => (t.accountId === cash.uid || t.toAccountId === cash.uid) && t.status !== 'REJECTED').sort((a, b) => b.dateMillis - a.dateMillis)
  const ym = thisMonth(); const month = list.filter(t => inMonth(t, ym) && counted(t))
  const withdrawn = month.filter(t => t.toAccountId === cash.uid).reduce((s, t) => s + t.amountPaise, 0)
  const spent = month.filter(t => t.accountId === cash.uid && t.type === 'EXPENSE').reduce((s, t) => s + t.amountPaise, 0)
  const save = () => {
    const p = parseRupees(amt); if (!p) return
    const now = Date.now(); const d = fromIstDate(date)
    const base = { amountPaise: p, dateMillis: d, status: 'POSTED', confidence: 100, sources: 'MANUAL', createdAt: now, updatedAt: now, note: note || null }
    if (form === 'atm') db.put('transactions', { ...base, type: 'TRANSFER', direction: 'DEBIT', accountId: bank, toAccountId: cash.uid, categoryId: 'transfers.cash', method: 'ATM', merchantName: 'ATM withdrawal' })
    if (form === 'deposit') db.put('transactions', { ...base, type: 'TRANSFER', direction: 'DEBIT', accountId: cash.uid, toAccountId: bank, categoryId: 'transfers.cashdep', method: 'CASH', merchantName: 'Cash deposit' })
    if (form === 'spend') db.put('transactions', { ...base, type: 'EXPENSE', direction: 'DEBIT', accountId: cash.uid, categoryId: cat, method: 'CASH', merchantName: note || null })
    setForm(null); setAmt(''); setNote('')
  }
  return <Page title="Cash" actions={<><button onClick={() => setForm('atm')}>ATM withdrawal</button><button onClick={() => setForm('deposit')}>Cash deposit</button><button className="primary" onClick={() => setForm('spend')}>Spent cash</button></>}>
    <div className="stats"><Stat label="Cash in hand" value={money(balanceOf(cash, f))} /><Stat label="Withdrawn this month" value={money(withdrawn)} /><Stat label="Spent in cash this month" value={money(spent)} /></div>
    <p className="muted">An ATM withdrawal moves money from your bank to Cash (not spending). Spending happens when you record what the cash was used for.</p>
    <Card><TxnTable list={list} /></Card>
    {form && <Modal title={{ atm: 'ATM withdrawal', spend: 'Spent cash', deposit: 'Cash deposit' }[form]} onClose={() => setForm(null)}>
      <Field label="Amount (₹)"><input autoFocus inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} /></Field>
      <Field label="Date"><input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
      {form !== 'spend' && <Field label={form === 'atm' ? 'From bank account' : 'Into bank account'}><AccountSelect value={bank} onChange={setBank} kinds={['BANK']} /></Field>}
      {form === 'spend' && <Field label="Category"><CategorySelect value={cat} onChange={setCat} kinds={['EXPENSE']} allowEmpty={false} /></Field>}
      <Field label={form === 'spend' ? 'What for' : 'Note'}><input value={note} onChange={e => setNote(e.target.value)} /></Field>
      <footer><span className="grow" /><button className="primary" onClick={save}>Save</button></footer>
    </Modal>}
    <span hidden>{cats.size}</span>
  </Page>
}

