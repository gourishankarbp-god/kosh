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
// ====================================================================== transaction editor
export function TxnEditor({ uid, initial, onClose }: { uid?: string; initial?: Partial<Txn>; onClose: () => void }) {
  const db = useDb()
  const orig = uid ? db.get<Txn>('transactions', uid) : undefined
  const [t, setT] = useState<Partial<Txn>>(orig ?? { type: 'EXPENSE', direction: 'DEBIT', status: 'POSTED', method: 'UPI', dateMillis: fromIstDate(istDate(Date.now())), ...initial })
  const [amt, setAmt] = useState(t.amountPaise ? String(t.amountPaise / 100) : '')
  const existingSplits = uid ? db.rows('transaction_splits').filter(s => s.transactionId === uid) : []
  const [splits, setSplits] = useState<{ categoryId: string | null; amt: string; uid?: string }[]>(existingSplits.map(s => ({ categoryId: s.categoryId, amt: String(s.amountPaise / 100), uid: s.uid })))
  const [learn, setLearn] = useState(false)
  const [err, setErr] = useState('')
  const [person, setPerson] = useState('')
  const set = (p: Partial<Txn>) => setT(x => ({ ...x, ...p }))
  // "Lent" / "Borrowed" are choices in the Type list for new entries; they are saved as a tracked loan, not as a transaction type.
  const loanMode = !uid && (t.type === 'LENT' || t.type === 'BORROWED')
  const picked = t.accountId ? db.get<Account>('accounts', t.accountId) : undefined
  const cardLink = picked && isDebitCard(picked) ? debitCardLink(db, picked) : undefined
  const amountPaise = parseRupees(amt) ?? 0
  const splitSum = splits.reduce((s, x) => s + (parseRupees(x.amt) ?? 0), 0)

  const save = (status?: string) => {
    if (!amountPaise) return setErr('Enter an amount.')
    if (splits.length && splitSum !== amountPaise) return setErr(`Split parts add up to ${money(splitSum)}, not ${money(amountPaise)}.`)
    if (loanMode) {
      if (!person.trim()) return setErr("Enter the person's name.")
      if (!t.accountId) return setErr(t.type === 'LENT' ? 'Choose the account you paid from.' : 'Choose the account the money came into.')
      try { createLoan(db, t.type as LoanKind, person, { amountPaise, dateMillis: t.dateMillis!, accountId: t.accountId, method: t.method ?? 'UPI', note: t.note }) } catch (e: any) { return setErr(e.message) }
      toast(t.type === 'LENT' ? `Lent ${money(amountPaise, { paise: false })} to ${person.trim()} — track it under Plan › Loans` : `Borrowed ${money(amountPaise, { paise: false })} from ${person.trim()} — track it under Plan › Loans`)
      return onClose()
    }
    // Paying with a debit card means paying from the bank account it is linked to.
    const spend = t.type === 'TRANSFER' ? undefined : resolveSpendAccount(db, t.accountId)
    if (spend?.linkMissing) return setErr('This debit card is not linked to a bank account any more. Edit the card under Money › Accounts.')
    const now = Date.now()
    const direction = t.type === 'INCOME' || t.type === 'REFUND' ? 'CREDIT' : t.type === 'TRANSFER' ? (t.direction ?? 'DEBIT') : 'DEBIT'
    const row = { ...t, ...(spend?.card ? { accountId: spend.accountId, accountLast4: spend.accountLast4 } : {}), amountPaise, direction, status: status ?? t.status ?? 'POSTED', updatedAt: now, createdAt: t.createdAt ?? now, sources: t.sources ?? 'MANUAL', confidence: t.confidence ?? 100 }
    const id = db.put('transactions', row, uid)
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
    <div className="grid2">
      <Field label="Type"><select value={t.type} onChange={e => set({ type: e.target.value })}>{TYPES.map(x => <option key={x} value={x}>{typeLabel(x)}</option>)}{!uid && <><option value="LENT">Lent (I gave money to someone)</option><option value="BORROWED">Borrowed (I took money from someone)</option></>}</select></Field>
      <Field label="Amount (₹)"><input inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} autoFocus={!uid} /></Field>
      <Field label="Date"><input type="date" value={istDate(t.dateMillis!)} onChange={e => e.target.value && set({ dateMillis: fromIstDate(e.target.value) })} /></Field>
      <Field label="Method"><select value={t.method} onChange={e => { const m = e.target.value; const cash = m === 'CASH' && (t.type === 'EXPENSE' || loanMode) ? cashAccount(db) : undefined; set(cash ? { method: m, accountId: cash.uid, accountLast4: null } : { method: m }) }}>{METHODS.map(m => <option key={m}>{m}</option>)}</select></Field>
      <Field label={loanMode ? (t.type === 'LENT' ? 'Paid from account' : 'Received into account') : t.type === 'TRANSFER' ? 'From account' : 'Account'}><AccountSelect cards={t.type !== 'TRANSFER' && !loanMode} value={t.accountId ?? null}
        onChange={v => { const a = v ? db.get<Account>('accounts', v) : undefined; set({ accountId: v, accountLast4: a && !isDebitCard(a) ? a.last4 : null, ...(a && isDebitCard(a) ? { method: 'CARD' } : {}) }) }} /></Field>
      {t.type === 'TRANSFER' && <Field label="To account (cash, card, own account)"><AccountSelect value={t.toAccountId ?? null} onChange={v => set({ toAccountId: v })} /></Field>}
      {loanMode && <Field label={t.type === 'LENT' ? 'Lent to (person)' : 'Borrowed from (person)'}><input value={person} onChange={e => setPerson(e.target.value)} placeholder="Name" /></Field>}
      {!loanMode && <Field label="Merchant / payee"><input value={t.merchantName ?? ''} onChange={e => set({ merchantName: e.target.value || null })} /></Field>}
      {!loanMode && <Field label="Category"><CategorySelect value={t.categoryId ?? null} onChange={v => set({ categoryId: v })} /></Field>}
      <Field label="Note"><input value={t.note ?? ''} onChange={e => set({ note: e.target.value || null })} placeholder={loanMode ? 'What it was for, when it is due…' : ''} /></Field>
      {!loanMode && <Field label="Status"><select value={t.status} onChange={e => set({ status: e.target.value })}>{['POSTED', ...REVIEW_STATUSES, 'REJECTED'].map(s => <option key={s} value={s}>{statusLabel(s)}</option>)}</select></Field>}
    </div>
    {cardLink && <p className="muted">Debit card payment — charged to {cardLink.name}.</p>}
    {picked && isDebitCard(picked) && !cardLink && <p className="err">This debit card has no linked bank account. Edit it under Money › Accounts.</p>}
    {loanMode && <p className="muted">{t.type === 'LENT' ? 'Saved as a loan you can track and close under Plan › Loans. It is not counted as spending, and your account balance goes down by this amount until it is paid back.' : 'Saved as a loan you can track and close under Plan › Loans. It is not counted as income.'}</p>}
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

