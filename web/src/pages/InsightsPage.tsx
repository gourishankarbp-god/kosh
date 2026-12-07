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
import { taxSectionOf, runway } from '../v2'
// ====================================================================== Reports
const REPORTS = ['Monthly', 'Annual', 'Category', 'Merchant', 'Income', 'Cash', 'Transfers', 'LIC & insurance premiums', 'Bond instalments', 'Tax'] as const
export function Reports() {
  const db = useDb(); const cats = categories(db)
  const [kind, setKind] = useState<typeof REPORTS[number]>('Monthly')
  const [fy, setFy] = useState(fyStart(thisMonth())); const [period, setPeriod] = useState<'fy' | string>('fy')
  const months = fyMonths(fy)
  const [from, to] = period === 'fy' ? [monthRange(months[0])[0], monthRange(months[11])[1]] : monthRange(period)
  const inRange = txns(db).filter(t => t.dateMillis >= from && t.dateMillis <= to && counted(t))
  const years = [...new Set([...txns(db).map(t => fyStart(istMonth(t.dateMillis))), ...db.rows('archive_index').map(a => fyStart(a.uid)), fyStart(thisMonth())])].sort()
  let head: string[] = []; let rows: (string | number)[][] = []; let money_cols = new Set<number>()
  const sumBy = (list: Txn[], key: (t: Txn) => string) => { const m = new Map<string, number>(); list.forEach(t => m.set(key(t), (m.get(key(t)) ?? 0) + t.amountPaise)); return [...m.entries()].sort((a, b) => b[1] - a[1]) }
  const premium = (kinds: string[], catPrefix: string[]) => {
    const inv = new Map(db.rows('investments').filter(i => kinds.includes(i.kind)).map(i => [i.uid, i]))
    const fromEntries = db.rows('investment_entries').filter(e => inv.has(e.investmentId) && e.dateMillis >= from && e.dateMillis <= to).map(e => [istDate(e.dateMillis), inv.get(e.investmentId)!.name, e.kind.toLowerCase(), e.amountPaise, e.transactionId])
    const linked = new Set(fromEntries.map(e => e[4]))
    const fromTxns = inRange.filter(t => !linked.has(t.uid) && catPrefix.some(p => (t.categoryId ?? '').startsWith(p))).map(t => [istDate(t.dateMillis), t.merchantName ?? categoryPath(t.categoryId, cats), 'payment (not linked)', t.amountPaise, ''])
    return [...fromEntries, ...fromTxns].sort((a, b) => String(a[0]) < String(b[0]) ? -1 : 1).map(r => r.slice(0, 4) as (string | number)[])
  }
  switch (kind) {
    case 'Monthly': head = ['Month', 'Income', 'Spent', 'Invested & premiums', 'Refunds', 'Left over', 'Saved %']; money_cols = new Set([1, 2, 3, 4, 5])
      rows = months.filter(m => m <= thisMonth()).map(m => { const t = monthTotals(db, m); const left = t.income + t.refunds - t.expense - t.invested; return [monthLabel(m), t.income, t.expense, t.invested, t.refunds, left, t.income ? Math.round(left * 100 / t.income) + '%' : '—'] }); break
    case 'Annual': head = ['Financial year', 'Income', 'Spent', 'Invested & premiums', 'Left over']; money_cols = new Set([1, 2, 3, 4])
      rows = years.map(y => { const ts = fyMonths(y).map(m => monthTotals(db, m)); const s = (k: 'income' | 'expense' | 'invested' | 'refunds') => ts.reduce((a, t) => a + t[k], 0); return [fyLabel(y), s('income'), s('expense'), s('invested'), s('income') + s('refunds') - s('expense') - s('invested')] }); break
    case 'Category': { head = ['Category', 'Spent', 'Share']; money_cols = new Set([1]); const lines = expenseLines(db, inRange); const total = lines.reduce((s, l) => s + l.amountPaise, 0)
      const m = new Map<string, number>(); lines.forEach(l => m.set(l.categoryId, (m.get(l.categoryId) ?? 0) + l.amountPaise))
      rows = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([c, v]) => [categoryPath(c, cats), v, Math.round(v * 1000 / Math.max(1, total)) / 10 + '%']); break }
    case 'Merchant': head = ['Merchant', 'Spent', 'Payments']; money_cols = new Set([1])
      rows = sumBy(inRange.filter(t => t.type === 'EXPENSE'), t => t.merchantName ?? 'Unknown').map(([n, v]) => [n, v, inRange.filter(t => t.type === 'EXPENSE' && (t.merchantName ?? 'Unknown') === n).length]); break
    case 'Income': head = ['Source', 'Amount']; money_cols = new Set([1]); rows = sumBy(inRange.filter(t => t.type === 'INCOME' || t.type === 'REFUND'), t => categoryPath(t.categoryId, cats) + (t.merchantName ? ' · ' + t.merchantName : '')); break
    case 'Cash': { const c = cashAccount(db)?.uid; head = ['Month', 'Withdrawn', 'Spent in cash', 'Deposited']; money_cols = new Set([1, 2, 3])
      rows = (period === 'fy' ? months : [period]).filter(m => m <= thisMonth()).map(m => { const l = txns(db).filter(t => inMonth(t, m) && counted(t)); return [monthLabel(m), l.filter(t => t.toAccountId === c && t.categoryId === 'transfers.cash').reduce((s, t) => s + t.amountPaise, 0), l.filter(t => t.accountId === c && t.type === 'EXPENSE').reduce((s, t) => s + t.amountPaise, 0), l.filter(t => t.accountId === c && t.categoryId === 'transfers.cashdep').reduce((s, t) => s + t.amountPaise, 0)] }); break }
    case 'Transfers': head = ['Date', 'Kind', 'From', 'To', 'Amount']; money_cols = new Set([4])
      rows = inRange.filter(t => t.type === 'TRANSFER').sort((a, b) => a.dateMillis - b.dateMillis).map(t => [istDate(t.dateMillis), categoryPath(t.categoryId, cats), accountLabel(db, t.accountId), t.toAccountId ? accountLabel(db, t.toAccountId) : (t.merchantName ?? '—'), t.amountPaise]); break
    case 'LIC & insurance premiums': head = ['Date', 'Policy', 'Kind', 'Amount']; money_cols = new Set([3]); rows = premium(['LIC', 'INSURANCE'], ['investments.lic', 'insurance']); break
    case 'Tax': head = ['Date', 'Tax section', 'Category', 'Payee / payer', 'Amount']; money_cols = new Set([4])
      rows = inRange.filter(t => t.type !== 'TRANSFER').map(t => ({ t, sec: taxSectionOf(db, t.categoryId) })).filter(x => x.sec).sort((a, b) => a.t.dateMillis - b.t.dateMillis)
        .map(({ t, sec }) => [istDate(t.dateMillis), sec!, categoryPath(t.categoryId, cats), t.merchantName ?? '', t.amountPaise]); break
    case 'Bond instalments': head = ['Date', 'Bond', 'Kind', 'Amount']; money_cols = new Set([3]); rows = premium(['BOND'], ['investments.bonds']); break
  }
  const total = kind === 'Annual' ? [] : head.map((_, i) => money_cols.has(i) ? rows.reduce((s, r) => s + (Number(r[i]) || 0), 0) : null)
  const fileBase = `kosh-${kind.toLowerCase().replace(/[^a-z]+/g, '-')}-${period === 'fy' ? fyLabel(fy).replace(/\s/g, '') : period}`
  const asCsv = () => downloadText(fileBase + '.csv', [head, ...rows.map(r => r.map((v, i) => money_cols.has(i) ? (Number(v) / 100).toFixed(2) : v))].map(r => r.map(csvEscape).join(',')).join('\n'))
  const asXlsx = async () => { const XLSX = await import('xlsx'); const ws = XLSX.utils.aoa_to_sheet([head, ...rows.map(r => r.map((v, i) => money_cols.has(i) ? Number(v) / 100 : v))]); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, kind.slice(0, 30)); XLSX.writeFile(wb, fileBase + '.xlsx') }
  return <Page title="Reports" actions={<><button onClick={asCsv}>CSV</button><button onClick={asXlsx}>Excel</button><button onClick={() => print()}>Print / PDF</button></>}>
    <div className="tabs">{REPORTS.map(r => <button key={r} className={r === kind ? 'on' : ''} onClick={() => setKind(r)}>{r}</button>)}</div>
    {kind !== 'Annual' && <div className="filters">
      <Field label="Financial year"><select value={fy} onChange={e => { setFy(Number(e.target.value)); setPeriod('fy') }}>{years.map(y => <option key={y} value={y}>{fyLabel(y)}</option>)}</select></Field>
      {kind !== 'Monthly' && <Field label="Period"><select value={period} onChange={e => setPeriod(e.target.value)}><option value="fy">Whole year (Apr–Mar)</option>{months.filter(m => m <= thisMonth()).map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}</select></Field>}
    </div>}
    {kind === 'Tax' && <><p className="muted">Payments under tax sections (80C LIC/life insurance, 80D health insurance, HRA rent, 80TTA interest…) for your CA. Set or change a category's section under Manage › Categories & rules. This lists what Kosh saw — check limits and proofs with your CA.</p>
      <div className="stats">{[...rows.reduce((m, r) => m.set(String(r[1]), (m.get(String(r[1])) ?? 0) + Number(r[4])), new Map<string, number>())].map(([k, v]) => <Stat key={k} label={k} value={money(v, { paise: false })} />)}</div></>}
    {['Category', 'Merchant', 'Income', 'Transfers'].includes(kind) && from < monthRange(firstKeptMonth())[0] && <p className="muted">Months before {monthLabel(firstKeptMonth())} are archived; item-level reports cover only months kept here (totals reports include archived months).</p>}
    <Card>{!rows.length ? <Empty>Nothing in this period.</Empty> : <table className="tbl"><thead><tr>{head.map((h, i) => <th key={h} className={money_cols.has(i) ? 'r' : ''}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, j) => <tr key={j}>{r.map((v, i) => <td key={i} className={money_cols.has(i) ? 'r' : ''}>{money_cols.has(i) ? money(Number(v)) : v}</td>)}</tr>)}</tbody>
      {total.some(x => x != null) && <tfoot><tr>{total.map((v, i) => <td key={i} className={money_cols.has(i) ? 'r' : ''}>{i === 0 ? 'Total' : v != null ? money(v) : ''}</td>)}</tr></tfoot>}</table>}</Card>
  </Page>
}

// ====================================================================== AI assistant
export function Assistant() {
  const db = useDb()
  const [q, setQ] = useState(''); const [a, setA] = useState(''); const [busy, setBusy] = useState(''); const [err, setErr] = useState('')
  const [ym, setYm] = useState(addMonths(thisMonth(), -1))
  const saved = db.rows('summaries').find(s => s.month === ym)
  const [sugg, setSugg] = useState<(AI.Suggestion & { on: boolean })[]>([])
  const unknown = AI.unknownMessages(db).length
  const run = async (label: string, f: () => Promise<void>) => { setBusy(label); setErr(''); try { await f() } catch (e: any) { setErr(e.message) } setBusy('') }
  const hasKey = !!AI.aiSettings.key
  return <Page title="AI assistant">
    {!hasKey && <p className="note">Add your free Gemini API key in <a href="#/settings">Settings</a> to use the assistant.</p>}
    <Card title="Ask about your money"><p className="muted">Gemini sees monthly totals, categories and top merchants only — never account numbers, names or message text.</p>
      <div className="row"><input className="grow" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Enter' && q && run('ask', async () => setA(await AI.ask(db, q)))} placeholder="How much did I spend on food delivery this financial year?" />
        <button className="primary" disabled={!hasKey || !q || !!busy} onClick={() => run('ask', async () => setA(await AI.ask(db, q)))}>{busy === 'ask' ? 'Thinking…' : 'Ask'}</button></div>
      {a && <div className="answer">{a}</div>}</Card>
    <Card title="Monthly summary" actions={<MonthSwitch ym={ym} set={setYm} />}>
      {saved ? <div className="answer">{saved.text}</div> : <Empty>No summary for {monthLabel(ym)} yet.</Empty>}
      <button disabled={!!busy} onClick={() => run('sum', async () => { const text = await AI.summary(db, ym); db.put('summaries', { month: ym, text, source: hasKey ? 'AI' : 'LOCAL', createdAt: Date.now() }, saved?.uid) })}>{busy === 'sum' ? 'Writing…' : saved ? 'Write again' : 'Write summary'}</button></Card>
    <Card title="Messages the rules could not read"><p>{unknown} skipped message(s) mention an amount. Gemini reads them with identifiers masked; results go to Review for your approval.</p>
      <button disabled={!hasKey || !unknown || !!busy} onClick={() => run('read', async () => { const s = await AI.readUnknown(db); setSugg(s.map(x => ({ ...x, on: true }))); if (!s.length) setErr('No transactions found in those messages.') })}>{busy === 'read' ? 'Reading…' : 'Read with AI'}</button>
      {sugg.length > 0 && <><table className="tbl"><tbody>{sugg.map((s, i) => <tr key={i}><td><input type="checkbox" checked={s.on} onChange={e => setSugg(sugg.map((x, j) => j === i ? { ...x, on: e.target.checked } : x))} /></td><td>{fmtDay(s.dateMillis)}</td><td>{s.merchant ?? '—'}</td><td>{typeLabel(s.type)}</td><td>{s.categoryId}</td><td className="r">{money(s.amountPaise)}</td></tr>)}</tbody></table>
        <button className="primary" onClick={() => { const now = Date.now(); sugg.filter(s => s.on).forEach(s => { const raw = db.get('raw_messages', s.rawUid); const id = db.put('transactions', { type: s.type, direction: s.direction, status: 'NEEDS_REVIEW', amountPaise: s.amountPaise, dateMillis: s.dateMillis, merchantName: s.merchant, categoryId: s.categoryId, confidence: s.confidence, sources: raw?.source ?? 'SMS', note: 'Read by AI — please check', createdAt: now, updatedAt: now, method: 'OTHER' }); db.put('raw_messages', { outcome: 'RECOGNISED', transactionId: id, confidence: s.confidence }, s.rawUid) }); setSugg([]); go('review') }}>Add selected to Review</button></>}</Card>
    {err && <p className="err">{err}</p>}
  </Page>
}

