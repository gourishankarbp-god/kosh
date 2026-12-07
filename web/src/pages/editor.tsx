import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useApp, useDb, go } from '../app'
import type { LocalDb, Row } from '../db'
import { firstKeptMonth, istMonth } from '../db'
import {
  accounts, accountLabel, addMonths, balanceOf, budgetImpact, budgetStatus, byTopCategory, cashAccount, categories, categoryPath, compact, counted, csvEscape,
  downloadText, expenseLines, flows, fmtDay, fromIstDate, fyLabel, fyMonths, fyStart, greeting, inMonth, investmentHistory, istDate, METHODS, money,
  monthLabel, monthRange, upcomingBudgets, budgetStartChoices, monthTotals, moneySummary, nextDue, parseRupees, PLAN_KINDS, REVIEW_STATUSES, thisMonth, totals, txns, TYPES, FREQUENCIES,
  debitCards, debitCardLink, isDebitCard, resolveSpendAccount, isLoanAcct,
  type Account, type Category, type Txn,
} from '../logic'
import { loanList, createLoan, loanMove, closeLoan, reopenLoan, type Loan, type LoanKind, type LoanStep } from '../loans'
import { readStatement, type StmtRow } from '../statement'
import { importRows, readScreenshot } from '../importer'
import * as AI from '../ai'
import { toast } from '../toast'

import { Card, Stat, Page, Modal, Field, Bar, BudgetImpact, Empty, MonthSwitch, CategorySelect, AccountSelect, typeLabel, statusLabel, sign, TxnTable } from './ui'
import { linkToLoan, unlinkLoan, suggestLoan, loanDueRule } from '../v2'
import { extractReceipt } from '../importer'
import { LOAN_CATEGORY } from '../loans'
import { Attachments, attachFile } from './attachments'
// ====================================================================== transaction editor
export function TxnEditor({ uid, initial, onClose }: { uid?: string; initial?: Partial<Txn>; onClose: () => void }) {
  const db = useDb()
  const orig = uid ? db.get<Txn>('transactions', uid) : undefined
  const [t, setT] = useState<Partial<Txn>>(() => { const x: Partial<Txn> = orig ?? { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', method: 'UPI', dateMillis: fromIstDate(istDate(Date.now())), ...initial }; return x.type === 'LENT' || x.type === 'BORROWED' ? { ...x, type: 'TRANSFER' } : x })
  const [amt, setAmt] = useState(t.amountPaise ? String(t.amountPaise / 100) : '')
  const existingSplits = uid ? db.rows('transaction_splits').filter(s => s.transactionId === uid) : []
  const [splits, setSplits] = useState<{ categoryId: string | null; amt: string; uid?: string }[]>(existingSplits.map(s => ({ categoryId: s.categoryId, amt: String(s.amountPaise / 100), uid: s.uid })))
  const [learn, setLearn] = useState(false)
  const [err, setErr] = useState('')
  const [person, setPerson] = useState('')
  const set = (p: Partial<Txn>) => setT(x => ({ ...x, ...p }))
  const { sync } = useApp()
  // A new transfer can go to a person: lending, borrowing, paying back or receiving back. It is saved on that loan (Plan › Loans).
  // "Lent" / "Borrowed" in the Type list are the same thing, kept for habit.
  const [loanDir, setLoanDir] = useState<'' | 'LENT' | 'BORROWED' | 'PAYBACK' | 'RECEIVED'>(initial?.type === 'LENT' || initial?.type === 'BORROWED' ? initial.type as any : '')
  const [loanPick, setLoanPick] = useState('')
  const [extraAsNew, setExtraAsNew] = useState(true)
  const [linkPick, setLinkPick] = useState('')
  const [receipt, setReceipt] = useState<File | null>(null)
  const [scanning, setScanning] = useState('')
  const loanMode = !uid && t.type === 'TRANSFER' && !!loanDir
  const loanKind: LoanKind = loanDir === 'LENT' || loanDir === 'RECEIVED' ? 'LENT' : 'BORROWED'
  const loanStep: LoanStep = loanDir === 'PAYBACK' || loanDir === 'RECEIVED' ? 'repayment' : 'principal'
  const outOf = loanKind === 'LENT' ? loanStep === 'principal' : loanStep === 'repayment'
  const openLoans = loanList(db).filter(l => !l.closed && l.kind === loanKind)
  const chosenLoan = openLoans.find(l => l.uid === loanPick)
  const linkedLoan = uid && orig?.categoryId === LOAN_CATEGORY ? [orig.accountId, orig.toAccountId].map(a => a && db.get<Account>('accounts', a)).find(a => a && isLoanAcct(a)) : undefined
  const canUnlink = !!linkedLoan && db.rows('audit_log').some(a => a.transactionId === uid && a.action === 'LINKED_LOAN')
  const suggested = uid && orig && !linkedLoan ? suggestLoan(db, orig) : undefined
  const picked = t.accountId ? db.get<Account>('accounts', t.accountId) : undefined
  const cardLink = picked && isDebitCard(picked) ? debitCardLink(db, picked) : undefined
  const amountPaise = parseRupees(amt) ?? 0
  const splitSum = splits.reduce((s, x) => s + (parseRupees(x.amt) ?? 0), 0)

  const save = (status?: string) => {
    if (!amountPaise) return setErr('Enter an amount.')
    if (splits.length && splitSum !== amountPaise) return setErr(`Split parts add up to ${money(splitSum)}, not ${money(amountPaise)}.`)
    if (loanMode) {
      if (!t.accountId) return setErr(outOf ? 'Choose the account you paid from.' : 'Choose the account the money came into.')
      const move = { amountPaise, dateMillis: t.dateMillis!, accountId: t.accountId, method: t.method ?? 'UPI', note: t.note }
      try {
        if (loanStep === 'principal' && !chosenLoan) {
          if (!person.trim()) return setErr("Enter the person's name, or pick one of your open loans.")
          createLoan(db, loanKind, person, move)
        } else {
          if (!chosenLoan) return setErr('Choose whose loan this is.')
          const over = loanStep === 'repayment' ? amountPaise - Math.max(0, chosenLoan.pending) : 0
          if (over > 0 && extraAsNew) {
            // Paid back more than was owed: settle this loan and start one the other way round for the extra.
            if (chosenLoan.pending > 0) loanMove(db, chosenLoan.uid, loanKind, chosenLoan.person, 'repayment', { ...move, amountPaise: chosenLoan.pending })
            createLoan(db, loanKind === 'LENT' ? 'BORROWED' : 'LENT', chosenLoan.person, { ...move, amountPaise: over, note: 'Extra over the amount owed' })
          } else loanMove(db, chosenLoan.uid, loanKind, chosenLoan.person, loanStep, move)
          const after = loanList(db).find(l => l.uid === chosenLoan.uid)
          if (after && after.pending <= 0 && loanStep === 'repayment') toast(`${chosenLoan.person}'s loan is settled — close it under Plan › Loans`, 'ok')
        }
      } catch (e: any) { return setErr(e.message) }
      const who = chosenLoan?.person ?? person.trim()
      toast({ LENT: `Lent ${money(amountPaise, { paise: false })} to ${who}`, BORROWED: `Borrowed ${money(amountPaise, { paise: false })} from ${who}`, PAYBACK: `Paid ${money(amountPaise, { paise: false })} back to ${who}`, RECEIVED: `${who} paid back ${money(amountPaise, { paise: false })}` }[loanDir as string] + ' — see Plan › Loans')
      return onClose()
    }
    // Paying with a debit card means paying from the bank account it is linked to.
    const spend = t.type === 'TRANSFER' ? undefined : resolveSpendAccount(db, t.accountId)
    if (spend?.linkMissing) return setErr('This debit card is not linked to a bank account any more. Edit the card under Money › Accounts.')
    const now = Date.now()
    const direction = t.type === 'INCOME' || t.type === 'REFUND' ? 'CREDIT' : t.type === 'TRANSFER' ? (t.direction ?? 'DEBIT') : 'DEBIT'
    const row = { ...t, ...(spend?.card ? { accountId: spend.accountId, accountLast4: spend.accountLast4 } : {}), amountPaise, direction, status: status ?? t.status ?? 'POSTED', updatedAt: now, createdAt: t.createdAt ?? now, sources: t.sources ?? 'MANUAL', confidence: t.confidence ?? 100 }
    const id = db.put('transactions', row, uid)
    if (receipt) attachFile(db, sync.store, id, receipt).catch(e => toast('Receipt not attached: ' + e.message, 'bad'))
    const mainLines = splits.length ? splits.map(s => ({ categoryId: s.categoryId ?? 'other', amountPaise: parseRupees(s.amt) ?? 0 })) : [{ categoryId: row.categoryId ?? 'other', amountPaise }]
    if (row.type === 'EXPENSE' && row.status === 'POSTED') {
      // The expense is now saved, so this is the budget position after it (it is already counted).
      const cats = categories(db)
      budgetStatus(db, istMonth(row.dateMillis!)).filter(b => mainLines.some(l => l.categoryId === b.categoryId || cats.get(l.categoryId)?.parentId === b.categoryId)).forEach(b => {
        if (b.pct >= 100) toast(`${b.name}: over budget by ${money(b.spent - b.available, { paise: false })}`, 'bad')
        else toast(`${b.name}: ${money(b.available - b.spent, { paise: false })} left (${b.pct}% used)`, b.pct >= 80 ? 'warn' : 'ok')
      })
    }
    db.put('audit_log', { transactionId: id, at: now, action: uid ? (status && status !== orig?.status ? 'STATUS_' + status : 'EDITED') : 'CREATED', before: orig ? JSON.stringify(orig) : null, after: JSON.stringify(row) })
    existingSplits.filter(s => !splits.some(x => x.uid === s.uid)).forEach(s => db.remove('transaction_splits', s.uid))
    splits.forEach(s => db.put('transaction_splits', { transactionId: id, categoryId: s.categoryId ?? 'other', amountPaise: parseRupees(s.amt) ?? 0, note: null }, s.uid))
    if (learn && t.merchantKey && t.categoryId) db.put('merchants', { categoryId: t.categoryId, source: 'USER' }, t.merchantKey)
    onClose()
  }
  const del = () => {
    if (!uid || !confirm('Delete this transaction?')) return
    existingSplits.forEach(s => db.remove('transaction_splits', s.uid))
    db.put('audit_log', { transactionId: uid, at: Date.now(), action: 'DELETED', before: JSON.stringify(orig), after: null })
    db.remove('transactions', uid); onClose()
  }
  const raws = uid ? db.rows('raw_messages').filter(r => r.transactionId === uid) : []
  return <Modal title={uid ? 'Edit transaction' : 'Add transaction'} onClose={onClose} wide>
    {!uid && <div className="scan"><label className="link">📷 Scan a receipt or bill<input type="file" accept="image/*" hidden onChange={async e => {
      const f = e.target.files?.[0]; if (!f) return
      setReceipt(f); setScanning('Reading the receipt on this computer…')
      try {
        const { readScreenshot } = await import('../importer'); const r = await readScreenshot(f); const x = extractReceipt(r.text)
        if (x.amountPaise) setAmt(String(x.amountPaise / 100))
        set({ type: 'EXPENSE', ...(x.date ? { dateMillis: fromIstDate(x.date) } : {}), ...(x.merchant ? { merchantName: x.merchant } : {}) })
        setScanning(x.amountPaise ? `Found ${money(x.amountPaise)}${x.merchant ? ' at ' + x.merchant : ''}${x.date ? ' on ' + x.date : ''} — check and save. The photo is attached.` : 'Could not find a total — type the amount. The photo is attached.')
      } catch (er: any) { setScanning('Could not read it: ' + er.message) }
    }} /></label>{scanning && <small className="muted"> {scanning}</small>}</div>}
    {!uid && t.type === 'TRANSFER' && <div className="seg" role="tablist" aria-label="Transfer to">
      {([['', 'Own account'], ['LENT', 'Lent'], ['BORROWED', 'Borrowed'], ['PAYBACK', 'Pay back'], ['RECEIVED', 'Received back']] as const).map(([k, l]) =>
        <button key={k} role="tab" aria-selected={loanDir === k} className={loanDir === k ? 'on' : ''} onClick={() => { setLoanDir(k); setLoanPick('') }}>{l}</button>)}
    </div>}
    <div className="grid2">
      <Field label="Type"><select value={t.type} onChange={e => set({ type: e.target.value })}>{TYPES.map(x => <option key={x} value={x}>{typeLabel(x)}</option>)}</select></Field>
      <Field label="Amount (₹)"><input inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} autoFocus={!uid} /></Field>
      <Field label="Date"><input type="date" value={istDate(t.dateMillis!)} onChange={e => e.target.value && set({ dateMillis: fromIstDate(e.target.value) })} /></Field>
      <Field label="Method"><select value={t.method} onChange={e => { const m = e.target.value; const cash = m === 'CASH' && (t.type === 'EXPENSE' || loanMode) ? cashAccount(db) : undefined; set(cash ? { method: m, accountId: cash.uid, accountLast4: null } : { method: m }) }}>{METHODS.map(m => <option key={m}>{m}</option>)}</select></Field>
      <Field label={loanMode ? (outOf ? 'Paid from account' : 'Received into account') : t.type === 'TRANSFER' ? 'From account' : 'Account'}><AccountSelect cards={t.type !== 'TRANSFER' && !loanMode} value={t.accountId ?? null}
        onChange={v => { const a = v ? db.get<Account>('accounts', v) : undefined; set({ accountId: v, accountLast4: a && !isDebitCard(a) ? a.last4 : null, ...(a && isDebitCard(a) ? { method: 'CARD' } : {}) }) }} /></Field>
      {t.type === 'TRANSFER' && !loanMode && <Field label="To account (cash, card, own account)"><AccountSelect value={t.toAccountId ?? null} onChange={v => set({ toAccountId: v })} /></Field>}
      {loanMode && <Field label={{ LENT: 'Lent to', BORROWED: 'Borrowed from', PAYBACK: 'Paying back', RECEIVED: 'Received back from' }[loanDir as string] ?? ''}>
        <select value={loanPick} onChange={e => setLoanPick(e.target.value)}>
          {loanStep === 'principal' ? <option value="">New person…</option> : <option value="">Choose…</option>}
          {openLoans.map(l => <option key={l.uid} value={l.uid}>{l.person} · {l.kind === 'LENT' ? 'owes you' : 'you owe'} {money(Math.max(0, l.pending), { paise: false })}</option>)}
        </select></Field>}
      {loanMode && loanStep === 'principal' && !chosenLoan && <Field label="Person's name"><input value={person} onChange={e => setPerson(e.target.value)} placeholder="Name" /></Field>}
      {!loanMode && <Field label="Merchant / payee"><input value={t.merchantName ?? ''} onChange={e => set({ merchantName: e.target.value || null })} /></Field>}
      {!loanMode && <Field label="Category"><CategorySelect value={t.categoryId ?? null} onChange={v => set({ categoryId: v })} /></Field>}
      <Field label="Note"><input value={t.note ?? ''} onChange={e => set({ note: e.target.value || null })} placeholder={loanMode ? 'What it was for, when it is due…' : ''} /></Field>
      {!loanMode && <Field label="Status"><select value={t.status} onChange={e => set({ status: e.target.value })}>{['POSTED', ...REVIEW_STATUSES, 'REJECTED'].map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}</select></Field>}
    </div>
    {cardLink && <p className="muted">Debit card payment — charged to {cardLink.name}.</p>}
    {picked && isDebitCard(picked) && !cardLink && <p className="err">This debit card has no linked bank account. Edit it under Money › Accounts.</p>}
    {loanMode && chosenLoan && amountPaise > 0 && (() => {
      const now = Math.max(0, chosenLoan.pending); const after = loanStep === 'principal' ? now + amountPaise : now - amountPaise
      const label = (v: number) => loanKind === 'LENT' ? `${money(Math.abs(v), { paise: false })} ${v >= 0 ? 'owed to you' : 'you owe'}` : `${money(Math.abs(v), { paise: false })} ${v >= 0 ? 'you owe' : 'owed to you'}`
      return <div className="impact"><div className="kv"><b>{chosenLoan.person}</b><span>{label(now)} → <b>{after < 0 && extraAsNew ? `settled, plus ${money(-after, { paise: false })} the other way` : label(after)}</b></span></div>
        {after < 0 && <label className="check"><input type="checkbox" checked={extraAsNew} onChange={e => setExtraAsNew(e.target.checked)} /> This is {money(-after, { paise: false })} more than {loanKind === 'LENT' ? 'they owed' : 'you owed'}: settle the loan and record the extra as {loanKind === 'LENT' ? `money you now owe ${chosenLoan.person}` : `money ${chosenLoan.person} now owes you`}</label>}</div>
    })()}
    {loanMode && <p className="muted">Saved on the loan (Plan › Loans). Loans are transfers: not counted as spending or income.</p>}
    {uid && orig?.status !== 'REJECTED' && (linkedLoan ? <p className="muted">Part of the loan with {linkedLoan.name.replace(/^(Lent|Borrowed) · /, '')}.{canUnlink && <> <button className="link" onClick={() => { if (unlinkLoan(db, uid)) { toast('Unlinked from the loan'); onClose() } else toast('This link was made on the phone — undo it there', 'warn') }}>Unlink</button></>}</p>
      : loanList(db).some(l => !l.closed) && <div className="row"><span className="muted">{suggested ? `Is this to do with ${suggested.name.replace(/^(Lent|Borrowed) · /, '')}'s loan?` : 'Part of a loan?'}</span>
        <select value={linkPick || suggested?.uid || ''} onChange={e => setLinkPick(e.target.value)}><option value="">Link to a loan…</option>{loanList(db).filter(l => !l.closed).map(l => <option key={l.uid} value={l.uid}>{l.kind === 'LENT' ? 'Lent' : 'Borrowed'} · {l.person}</option>)}</select>
        <button disabled={!(linkPick || suggested)} onClick={() => { try { linkToLoan(db, uid, linkPick || suggested!.uid); toast('Linked to the loan — no longer counted as spending or income'); onClose() } catch (e: any) { setErr(e.message) } }}>Link</button></div>)}
    {uid && <Attachments txnUid={uid} />}
    {t.type === 'EXPENSE' && amountPaise > 0 && <BudgetImpact exclude={uid} counts={(t.status ?? 'POSTED') === 'POSTED'} dateMillis={t.dateMillis!}
      lines={splits.length ? splits.map(s => ({ categoryId: s.categoryId ?? 'other', amountPaise: parseRupees(s.amt) ?? 0 })) : [{ categoryId: t.categoryId ?? 'other', amountPaise }]} />}
    {t.merchantKey && t.categoryId !== orig?.categoryId && <label className="check"><input type="checkbox" checked={learn} onChange={e => setLearn(e.target.checked)} /> Always use this category for {t.merchantName}</label>}
    {t.type === 'EXPENSE' && <div className="splits">
      <b>Split across categories</b> <button className="link" onClick={() => setSplits([...splits, { categoryId: t.categoryId ?? null, amt: '' }])}>+ add part</button>
      {splits.map((s, i) => <div key={i} className="row"><CategorySelect value={s.categoryId} allowEmpty={false} kinds={['EXPENSE']} onChange={v => setSplits(splits.map((x, j) => j === i ? { ...x, categoryId: v } : x))} />
        <input inputMode="decimal" placeholder="₹" value={s.amt} onChange={e => setSplits(splits.map((x, j) => j === i ? { ...x, amt: e.target.value } : x))} />
        <button className="link" onClick={() => setSplits(splits.filter((_, j) => j !== i))}>remove</button></div>)}
      {splits.length > 0 && <small className={splitSum === amountPaise ? 'muted' : 'err'}>Parts: {money(splitSum)} of {money(amountPaise)}</small>}
    </div>}
    {raws.length > 0 && <details><summary>Source messages ({raws.length})</summary>{raws.map(r => <pre key={r.uid}>{r.sender}: {r.body || '(text removed after the retention period)'}</pre>)}</details>}
    {err && <p className="err">{err}</p>}
    <footer>
      {uid && <button className="danger" onClick={del}>Delete</button>}
      <span className="grow" />
      {uid && REVIEW_STATUSES.includes(orig?.status ?? '') && <button onClick={() => save('POSTED')}>Approve</button>}
      <button className="primary" onClick={() => save()}>Save</button>
    </footer>
  </Modal>
}

