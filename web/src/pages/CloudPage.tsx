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
import { useLlm } from './InsightsPage'
// ====================================================================== Archive
export function Archive({ arg }: { arg?: string }) {
  const db = useDb(); const { sync } = useApp(); const cats = categories(db)
  const [rows, setRows] = useState<Txn[] | null>(null); const [err, setErr] = useState('')
  useEffect(() => { if (!arg) return; setRows(null); setErr(''); db.fetchArchive(sync.store, arg).then(r => setRows(r as Txn[]), e => setErr(e.message)) }, [arg])
  if (arg) return <Page title={`Archive · ${monthLabel(arg)}`} actions={<a href="#/archive">← All months</a>}>
    <p className="muted">Fetched from your Google Drive on request; read-only.</p>{err && <p className="err">{err}</p>}{!rows && !err && <p>Loading…</p>}
    {rows && <Card><table className="tbl"><tbody>{rows.sort((a, b) => a.dateMillis - b.dateMillis).map(t => <tr key={t.uid}><td>{fmtDay(t.dateMillis)}</td><td>{t.merchantName ?? '—'}</td><td>{categoryPath(t.categoryId, cats)}</td><td>{statusLabel(t.status)}</td><td className={'r amt ' + t.type}>{sign(t)}{money(t.amountPaise)}</td></tr>)}</tbody></table></Card>}
  </Page>
  const list = db.rows('archive_index').sort((a, b) => a.uid < b.uid ? 1 : -1)
  return <Page title="Archive"><p className="muted">Kosh keeps the last 12 months on your devices. Older months are moved (encrypted) to your Google Drive by the phone; their totals stay available everywhere.</p>
    {!list.length ? <Empty>Nothing archived yet.</Empty> : <Card><table className="tbl"><thead><tr><th>Month</th><th className="r">Income</th><th className="r">Spent</th><th className="r">Invested</th><th className="r">Transactions</th></tr></thead>
      <tbody>{list.map(a => <tr key={a.uid} className="click" onClick={() => go('archive/' + a.uid)}><td>{monthLabel(a.uid)}</td><td className="r">{money(a.income, { paise: false })}</td><td className="r">{money(a.expense, { paise: false })}</td><td className="r">{money(a.invested, { paise: false })}</td><td className="r">{a.transactionCount}</td></tr>)}</tbody></table></Card>}
  </Page>
}

// ====================================================================== Settings
/** 24 words that stand in for the sync passphrase (same words on the phone). */
function RecoveryPhrase() {
  const db = useDb(); const { sync } = useApp()
  const [pass, setPass] = useState(''); const [words, setWords] = useState(''); const [shown, setShown] = useState(''); const [msg, setMsg] = useState(''); const [open, setOpen] = useState(false)
  if (!open) return <p><button className="link" onClick={() => setOpen(true)}>{db.connected ? 'Show my recovery phrase' : 'Forgot the passphrase? Connect with your 24-word recovery phrase'}</button></p>
  return <div className="recovery">
    {db.connected ? <>
      <p>The recovery phrase is your sync key written as 24 words. Anyone with it can read your Kosh data, so write it on paper and keep it safe — never in a chat or email.</p>
      {!shown ? <div className="row"><input type="password" placeholder="Your sync passphrase" value={pass} onChange={e => setPass(e.target.value)} />
        <button onClick={async () => { setMsg(''); try { setShown(await db.recoveryPhrase(sync.store, pass)); setPass('') } catch (e: any) { setMsg(e.message === 'Wrong sync passphrase' ? 'That passphrase is not right.' : e.message) } }}>Show</button></div>
        : <><ol className="words">{shown.split(' ').map((w, i) => <li key={i}>{w}</li>)}</ol><button onClick={() => setShown('')}>Hide</button></>}
    </> : <>
      <p>Type the 24 words in order, separated by spaces.</p>
      <textarea rows={3} value={words} onChange={e => setWords(e.target.value)} />
      <button className="primary" disabled={sync.busy} onClick={async () => { setMsg('Connecting…'); try { await sync.connect('', words); setWords(''); setMsg('Connected.') } catch (e: any) { setMsg(e.message) } }}>Sign in with Google & connect</button>
    </>}
    {msg && <p className="muted">{msg}</p>}
  </div>
}

/** Download, start or delete the on-device model. Nothing to pay, no key. */
function ModelManager() {
  const st = useLlm(); const [pick, setPick] = useState(AI.llm.modelId || AI.MODELS[0].id); const [cached, setCached] = useState<boolean | null>(null)
  useEffect(() => { AI.llm.isCached(pick).then(setCached) }, [pick, st.kind])
  const why = AI.llm.supported(); const m = AI.MODELS.find(x => x.id === pick)!
  return <Card title="On-device AI (free, private)">
    <p>Kosh's assistant runs an open model inside this browser on your graphics chip. It is downloaded once from Hugging Face and kept in this browser; your data never leaves this computer. No API key and no cost.</p>
    {why ? <p className="note">{why}</p> : <>
      <Field label="Model"><select value={pick} onChange={e => setPick(e.target.value)} disabled={st.kind === 'Downloading' || st.kind === 'Initializing'}>{AI.MODELS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>
      <small className="muted">{m.note} Download over Wi-Fi.</small>
      {st.kind === 'Downloading' && <><div className="progress"><i style={{ width: Math.round(st.progress * 100) + '%' }} /></div><small className="muted">{st.text}</small></>}
      {st.kind === 'Initializing' && <p className="muted">Starting the model…</p>}
      {st.kind === 'Ready' && <p><b>Ready:</b> {st.model}</p>}
      {st.kind === 'Error' && <p className="err">{st.msg}</p>}
      <div className="row">
        {st.kind !== 'Ready' && <button className="primary" disabled={st.kind === 'Downloading' || st.kind === 'Initializing'} onClick={() => AI.llm.load(pick)}>{cached ? 'Start model' : `Download (${(m.sizeMb / 1000).toFixed(1)} GB) & start`}</button>}
        {st.kind === 'Ready' && <button onClick={() => AI.llm.unload()}>Stop (free memory)</button>}
        {(cached || st.kind === 'Ready') && <button className="danger" onClick={() => confirm('Delete the downloaded model from this browser?') && AI.llm.remove().then(() => setCached(false))}>Delete model</button>}
      </div>
      <small className="muted">The model starts only when you press Start; it does not run in the background.</small>
    </>}
  </Card>
}

export function Settings() {
  const db = useDb(); const { sync } = useApp()
  const [cid, setCid] = useState(sync.clientId); const [pass, setPass] = useState(''); const [err, setErr] = useState(''); const [name, setName] = useState(localStorage.getItem('kosh.name') ?? '')
  return <Page title="Settings & sync">
    <Card title="Sync with your phone (Google Drive)">
      <p>Your data lives encrypted in a hidden Kosh folder in your own Google Drive. This browser keeps a copy of the last 12 months (in IndexedDB) and syncs changes both ways.</p>
      <Field label="Google OAuth client ID (from your Google Cloud project)"><input value={cid} onChange={e => setCid(e.target.value)} onBlur={() => sync.setClientId(cid)} placeholder="1234-abc.apps.googleusercontent.com" /></Field>
      {!db.connected ? <>
        <Field label="Sync passphrase (the one you set on the phone)"><input type="password" value={pass} onChange={e => setPass(e.target.value)} /></Field>
        <button className="primary" disabled={!cid || !pass || sync.busy} onClick={async () => { setErr(''); sync.setClientId(cid); try { await sync.connect(pass); setPass('') } catch (e: any) { setErr(e.message) } }}>{sync.busy ? 'Connecting…' : 'Sign in with Google & connect'}</button>
      </> : <>
        <p><b>Connected.</b> {sync.status}. Pending local changes: {db.outbox.size}.</p>
        <div className="row"><button className="primary" disabled={sync.busy} onClick={() => sync.run(true)}>{sync.busy ? 'Syncing…' : 'Sync now'}</button>
          <button onClick={() => db.disconnect(false)}>Disconnect (keep data here)</button>
          <button className="danger" onClick={() => confirm('Remove all Kosh data from this browser? Your Drive and phone keep everything.') && db.disconnect(true)}>Disconnect & clear this browser</button></div>
      </>}
      {err && <p className="err">{err}</p>}
      <RecoveryPhrase />
      <p className="muted">Battery and data: uploads happen 20 seconds after your last edit; new data is fetched when you return to this tab and every 10 minutes only while it is visible.</p>
    </Card>
    <Card title="Greeting"><Field label="Your name"><input value={name} onChange={e => setName(e.target.value)} onBlur={() => localStorage.setItem('kosh.name', name.trim())} /></Field></Card>
    <ModelManager />
    <Card title="Security">
      <ul className="muted"><li>Kosh never asks for or stores bank passwords, UPI PINs or OTPs.</li><li>Only the last 4 digits of account, card and policy numbers are kept.</li>
        <li>Everything in Drive is encrypted with AES-256 using a key derived from your passphrase; the passphrase never leaves your devices.</li>
        <li>The AI assistant runs on your own device (no data is sent to any AI service), and its findings always wait for your approval.</li><li>Every change to a transaction is kept in an audit log.</li></ul>
    </Card>
  </Page>
}

