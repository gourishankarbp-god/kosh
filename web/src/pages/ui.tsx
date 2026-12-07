import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
import { TxnEditor } from './editor'
import { toast } from '../toast'

// ====================================================================== building blocks
export const Card = ({ title, children, actions }: { title?: ReactNode; children: ReactNode; actions?: ReactNode }) => (
  <section className="card">{(title || actions) && <header><h3>{title}</h3><div className="actions">{actions}</div></header>}{children}</section>
)
export const Stat = ({ label, value, tone }: { label: string; value: string; tone?: string }) => <div className={'stat ' + (tone ?? '')}><span>{label}</span><b>{value}</b></div>
export const Page = ({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) => (
  <div className="page"><div className="page-head"><h1>{title}</h1><div className="actions">{actions}</div></div>{children}</div>
)
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => { const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [onClose])
  const ref = useRef<HTMLDivElement>(null)
  // On phones the dialog is a bottom sheet: drag it down to close; let go early and it springs back.
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null)
  const down = (e: React.PointerEvent) => {
    const el = ref.current; if (!el || innerWidth > 700 || el.scrollTop > 0 || (e.target as HTMLElement).closest('input, select, textarea, button, a, label')) return
    drag.current = { y: e.clientY, t: performance.now(), dy: 0 }; el.classList.add('dragging'); el.classList.remove('settle'); el.setPointerCapture(e.pointerId)
  }
  const move = (e: React.PointerEvent) => { const d = drag.current; if (!d || !ref.current) return; d.dy = Math.max(0, e.clientY - d.y); ref.current.style.transform = `translateY(${d.dy < 0 ? d.dy / 3 : d.dy}px)` }
  const up = () => {
    const d = drag.current, el = ref.current; drag.current = null; if (!d || !el) return
    el.classList.remove('dragging'); const v = d.dy / Math.max(1, performance.now() - d.t)
    if (d.dy > el.offsetHeight * 0.35 || v > 0.8) { el.classList.add('settle'); el.style.transform = 'translateY(105%)'; setTimeout(onClose, 220) }
    else { el.classList.add('settle'); el.style.transform = '' }
  }
  return <div className="modal-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}><div ref={ref} className={'modal' + (wide ? ' wide' : '')} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}><header><h3>{title}</h3><button className="link" onClick={onClose}>✕</button></header>{children}</div></div>
}
export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>
export const Bar = ({ pct, warn, ok }: { pct: number; warn?: boolean; ok?: boolean }) => <div className="bar"><i style={{ width: Math.min(100, pct) + '%' }} className={ok ? '' : warn || pct >= 100 ? 'warn' : pct >= 80 ? 'amber' : ''} /></div>

/** Shown while adding/editing an expense: how it moves the matching budget(s). */
export function BudgetImpact({ lines, dateMillis, exclude, counts }: { lines: { categoryId: string; amountPaise: number }[]; dateMillis: number; exclude?: string; counts: boolean }) {
  const db = useDb()
  const rows = budgetImpact(db, lines.filter(l => l.amountPaise > 0), istMonth(dateMillis), exclude)
  if (!rows.length) return null
  return <div className="impact">{rows.map(r => <div key={r.uid} className="impact-row">
    <div className="kv"><b>{r.name} budget</b><span>{money(r.before, { paise: false })} → <b className={r.pctAfter >= 100 ? 'err' : ''}>{money(r.after, { paise: false })}</b> of {money(r.available, { paise: false })}</span></div>
    <Bar pct={r.pctAfter} />
    <small className={r.pctAfter >= 100 ? 'err' : 'muted'}>{r.pctAfter >= 100 ? `Over by ${money(-r.left)}` : `${money(r.left)} left after this`}{!counts && ' · counts once you approve it'}</small>
  </div>)}</div>
}
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>

export function MonthSwitch({ ym, set, max }: { ym: string; set: (s: string) => void; max?: string }) {
  return <div className="month"><button onClick={() => set(addMonths(ym, -1))}>‹</button><b>{monthLabel(ym)}</b><button disabled={ym >= (max ?? thisMonth())} onClick={() => set(addMonths(ym, 1))}>›</button></div>
}

export function CategorySelect({ value, onChange, kinds, allowEmpty }: { value: string | null; onChange: (v: string | null) => void; kinds?: string[]; allowEmpty?: boolean }) {
  const db = useDb()
  const all = db.rows<Category>('categories').filter(c => !c.hidden && (!kinds || kinds.includes(c.kind))).sort((a, b) => a.sortOrder - b.sortOrder)
  const tops = all.filter(c => !c.parentId)
  return <select value={value ?? ''} onChange={e => onChange(e.target.value || null)}>
    {allowEmpty !== false && <option value="">— any / none —</option>}
    {tops.map(t => <optgroup key={t.id} label={t.name}><option value={t.id}>{t.name}</option>{all.filter(c => c.parentId === t.id).map(c => <option key={c.id} value={c.id}>{t.name} › {c.name}</option>)}</optgroup>)}
  </select>
}
export function AccountSelect({ value, onChange, empty = 'None', kinds, cards }: { value: string | null; onChange: (v: string | null) => void; empty?: string; kinds?: string[]; cards?: boolean }) {
  const db = useDb()
  return <select value={value ?? ''} onChange={e => onChange(e.target.value || null)}><option value="">{empty}</option>
    {accounts(db).filter(a => !kinds || kinds.includes(a.kind)).map(a => <option key={a.uid} value={a.uid}>{a.name}</option>)}
    {cards && debitCards(db).length > 0 && <optgroup label="Debit cards (charged to the linked bank account)">{debitCards(db).map(a => <option key={a.uid} value={a.uid}>{a.name}</option>)}</optgroup>}</select>
}

export const typeLabel = (t: string) => ({ EXPENSE: 'Expense', INCOME: 'Income', TRANSFER: 'Transfer', REFUND: 'Refund', INVESTMENT: 'Investment' } as any)[t] ?? t
export const statusLabel = (s: string) => ({ POSTED: 'Saved', PENDING_VERIFICATION: 'Check', NEEDS_REVIEW: 'Review', SUSPECTED_DUPLICATE: 'Duplicate?', REJECTED: 'Rejected' } as any)[s] ?? s
export const sign = (t: Txn) => (t.type === 'INCOME' || t.type === 'REFUND' ? '+' : t.type === 'TRANSFER' ? '' : '−')

export function TxnTable({ list, limit = 300 }: { list: Txn[]; limit?: number }) {
  const db = useDb(); const cats = categories(db)
  const [open, setOpen] = useState<string | null>(null)
  if (!list.length) return <Empty>No transactions.</Empty>
  return <>
    <table className="tbl"><thead><tr><th>Date</th><th>Merchant / note</th><th>Category</th><th>Account</th><th>Status</th><th className="r">Amount</th></tr></thead>
      <tbody>{list.slice(0, limit).map(t => <tr key={t.uid} onClick={() => setOpen(t.uid)} className="click">
        <td>{fmtDay(t.dateMillis)}</td><td>{t.merchantName ?? t.note ?? typeLabel(t.type)}{t.sources.includes('IMPORT') && <small className="tag">statement</small>}</td>
        <td>{categoryPath(t.categoryId, cats)}</td><td>{accountLabel(db, t.accountId)}{t.toAccountId && <> → {accountLabel(db, t.toAccountId)}</>}</td>
        <td><span className={'pill ' + t.status}>{statusLabel(t.status)}</span></td>
        <td className={'r amt ' + t.type}>{sign(t)}{money(t.amountPaise)}</td></tr>)}</tbody></table>
    {list.length > limit && <p className="muted">Showing {limit} of {list.length}. Narrow the filters to see more.</p>}
    {open && <TxnEditor uid={open} onClose={() => setOpen(null)} />}
  </>
}

