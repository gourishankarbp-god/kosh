import { useEffect, useState, type ReactNode } from 'react'
import { useApp, useDb } from '../app'
import { istMonth, type LocalDb } from '../db'
import type { RemoteStore } from '../remote'
import { accounts, accountLabel, addMonths, budgetImpact, budgetStatus, cashAccount, categories, categoryPath, counted, fmtDay, fromIstDate, istDate, METHODS, money, monthLabel, parseRupees, REVIEW_STATUSES, thisMonth, TYPES, debitCards, debitCardLink, isDebitCard, resolveSpendAccount, type Account, type Category, type Txn } from '../logic'
import { createLoan, type LoanKind } from '../loans'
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
  return <div className="modal-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}><div className={'modal' + (wide ? ' wide' : '')}><header><h3>{title}</h3><button className="link" onClick={onClose}>✕</button></header>{children}</div></div>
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

// ====================================================================== transaction editor
export function TxnEditor({ uid, initial, attach, onClose }: { uid?: string; initial?: Partial<Txn>; attach?: File; onClose: () => void }) {
  const db = useDb(); const { sync } = useApp()
  const [files, setFiles] = useState<File[]>(attach ? [attach] : [])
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
    if (files.length && db.connected) Promise.all(files.map(f => attachFile(db, sync.store, id, f))).then(() => toast(files.length === 1 ? 'Receipt attached' : `${files.length} files attached`), e => toast('Could not attach: ' + e.message, 'bad'))
    onClose()
  }
  const del = () => {
    if (!uid || !confirm('Delete this transaction?')) return
    existingSplits.forEach(s => db.remove('transaction_splits', s.uid))
    db.rows('attachments').filter(a => a.transactionId === uid).forEach(a => db.remove('attachments', a.uid))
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
    {!loanMode && <Attachments txn={uid} pending={files} setPending={setFiles} />}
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

// ====================================================================== receipts & attachments
/** Photos are shrunk to at most 1600 px (JPEG) before upload, so receipts stay small in Drive. */
export async function shrinkImage(f: File, max = 1600): Promise<Blob> {
  if (!f.type.startsWith('image/') || f.type === 'image/gif') return f
  try {
    const bmp = await createImageBitmap(f)
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
    if (k === 1 && f.size < 600_000) return f
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    return await new Promise<Blob>((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Could not compress the image')), 'image/jpeg', 0.82))
  } catch { return f }
}

/** Uploads a file (encrypted) to Drive and links it to a transaction. */
export async function attachFile(db: LocalDb, store: RemoteStore, txnUid: string, f: File) {
  const blob = await shrinkImage(f)
  if (blob.size > 10 * 1024 * 1024) throw new Error('Files up to 10 MB')
  const mime = blob.type || f.type || 'application/octet-stream'
  const ext = mime === 'image/jpeg' ? 'jpg' : (f.name.split('.').pop() ?? 'bin').slice(0, 5)
  const key = crypto.randomUUID() + '.' + ext
  await db.uploadDocument(store, key, new Uint8Array(await blob.arrayBuffer()))
  db.put('attachments', { transactionId: txnUid, kind: mime.startsWith('image/') ? 'RECEIPT' : 'FILE', name: f.name.replace(/\.[^.]+$/, '') + '.' + ext, mime, sizeBytes: blob.size, fileKey: key, addedAt: Date.now() })
}

function Attachments({ txn, pending, setPending }: { txn?: string; pending: File[]; setPending: (f: File[]) => void }) {
  const db = useDb(); const { sync } = useApp(); const [msg, setMsg] = useState('')
  const list = txn ? db.rows('attachments').filter(a => a.transactionId === txn) : []
  const view = async (fileKey: string, mime: string) => {
    setMsg('Downloading…')
    try { const b = await db.downloadDocument(sync.store, fileKey); if (!b) return setMsg('Not in Drive yet — open sync on the phone once.'); window.open(URL.createObjectURL(new Blob([b], { type: mime })), '_blank'); setMsg('') } catch (e: any) { setMsg(e.message) }
  }
  return <div className="attachments">
    <b>Receipts &amp; files</b>
    {list.map(a => <div key={a.uid} className="row"><span>📎 {a.name}</span><small className="muted">{Math.max(1, Math.round(a.sizeBytes / 1024))} KB</small>
      <button className="link" disabled={!db.connected} onClick={() => view(a.fileKey, a.mime)}>View</button>
      <button className="link" onClick={() => confirm('Remove this file from the transaction?') && db.remove('attachments', a.uid)}>Remove</button></div>)}
    {pending.map((f, i) => <div key={'p' + i} className="row"><span>📎 {f.name}</span><small className="muted">attached when you save</small><button className="link" onClick={() => setPending(pending.filter((_, j) => j !== i))}>Remove</button></div>)}
    {db.connected ? <label className="row"><input type="file" accept="image/*,application/pdf" onChange={e => { const f = e.target.files?.[0]; if (f) setPending([...pending, f]); e.target.value = '' }} /></label>
      : <small className="muted">Connect sync (Settings) to keep receipt photos — they are stored encrypted in your Google Drive.</small>}
    {msg && <small className="muted">{msg}</small>}
  </div>
}
