import { useEffect, useState } from 'react'
import { useApp, useDb, go } from '../app'
import { categories, categoryPath, fmtDay, money, monthLabel, totals, type Txn } from '../logic'
import * as AI from '../ai'
import { LocalDb } from '../db'
import { keyToWords, wordsToKey, splitPhrase } from '../recovery'
import { googleToken } from '../remote'
import { WrongPassphrase } from '../crypto'
import { Card, Page, Field, Empty, Modal, statusLabel, sign } from './ui'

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
export function Settings() {
  const db = useDb(); const { sync } = useApp()
  const [cid, setCid] = useState(sync.clientId); const [pass, setPass] = useState(''); const [err, setErr] = useState(''); const [name, setName] = useState(localStorage.getItem('kosh.name') ?? '')
  const [usePhrase, setUsePhrase] = useState(false); const [phrase, setPhrase] = useState(''); const [showWords, setShowWords] = useState(false)
  const [key, setKey] = useState(''); const [model, setModel] = useState(AI.aiSettings.model); const [aiMsg, setAiMsg] = useState('')
  return <Page title="Settings & sync">
    <Card title="Sync with your phone (Google Drive)">
      <p>Your data lives encrypted in a hidden Kosh folder in your own Google Drive. This browser keeps a copy of the last 12 months (in IndexedDB) and syncs changes both ways.</p>
      <Field label="Google OAuth client ID (from your Google Cloud project)"><input value={cid} onChange={e => setCid(e.target.value)} onBlur={() => sync.setClientId(cid)} placeholder="1234-abc.apps.googleusercontent.com" /></Field>
      {!db.connected ? <>
        {!usePhrase ? <>
          <Field label="Sync passphrase (the one you set on the phone)"><input type="password" value={pass} onChange={e => setPass(e.target.value)} /></Field>
          <div className="row"><button className="primary" disabled={!cid || !pass || sync.busy} onClick={async () => { setErr(''); sync.setClientId(cid); try { await sync.connect(pass); setPass('') } catch (e: any) { setErr(e.message) } }}>{sync.busy ? 'Connecting…' : 'Sign in with Google & connect'}</button>
            <button className="link" onClick={() => setUsePhrase(true)}>Forgot the passphrase? Use your 24-word recovery phrase</button></div>
        </> : <>
          <Field label={`Recovery phrase (${splitPhrase(phrase).length} of 24 words, in order)`}><textarea rows={4} value={phrase} onChange={e => setPhrase(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
          <div className="row"><button className="primary" disabled={!cid || splitPhrase(phrase).length !== 24 || sync.busy} onClick={async () => { setErr(''); sync.setClientId(cid); try { await sync.connectKey(await wordsToKey(phrase)); setPhrase('') } catch (e: any) { setErr(e.message) } }}>{sync.busy ? 'Connecting…' : 'Sign in with Google & recover'}</button>
            <button className="link" onClick={() => setUsePhrase(false)}>Use the passphrase instead</button></div>
        </>}
      </> : <>
        <p><b>Connected.</b> {sync.status}. Pending local changes: {db.outbox.size}.</p>
        <div className="row"><button className="primary" disabled={sync.busy} onClick={() => sync.run(true)}>{sync.busy ? 'Syncing…' : 'Sync now'}</button>
          <button onClick={() => db.disconnect(false)}>Disconnect (keep data here)</button>
          <button className="danger" onClick={() => confirm('Remove all Kosh data from this browser? Your Drive and phone keep everything.') && db.disconnect(true)}>Disconnect & clear this browser</button>
          <button onClick={() => setShowWords(true)}>Show recovery phrase</button></div>
      </>}
      {showWords && <RecoveryWords onClose={() => setShowWords(false)} />}
      {err && <p className="err">{err}</p>}
      <p className="muted">Battery and data: uploads happen 20 seconds after your last edit; new data is fetched when you return to this tab and every 10 minutes only while it is visible.</p>
    </Card>
    <Card title="Greeting"><Field label="Your name"><input value={name} onChange={e => setName(e.target.value)} onBlur={() => localStorage.setItem('kosh.name', name.trim())} /></Field></Card>
    <Card title="AI (Gemini free tier)">
      <p>{AI.aiSettings.key ? 'A key is saved in this browser.' : 'Paste a free key from Google AI Studio (aistudio.google.com → Get API key).'} On a shared computer, remove it when you are done.</p>
      <div className="grid2"><Field label="Gemini API key"><input type="password" value={key} onChange={e => setKey(e.target.value)} /></Field>
        <Field label="Model"><input list="models" value={model} onChange={e => setModel(e.target.value)} /><datalist id="models">{AI.MODELS.map(m => <option key={m} value={m} />)}</datalist></Field></div>
      <div className="row"><button className="primary" onClick={async () => { if (key) AI.aiSettings.key = key; AI.aiSettings.model = model; setKey(''); setAiMsg('Testing…'); try { setAiMsg('Gemini replied: ' + (await AI.gemini('Reply with the single word OK.', false, 10)).trim()) } catch (e: any) { setAiMsg(e.message) } }}>Save & test</button>
        {AI.aiSettings.key && <button onClick={() => { AI.aiSettings.key = ''; setAiMsg('Key removed.') }}>Remove key</button>}</div>
      {aiMsg && <p className="muted">{aiMsg}</p>}
    </Card>
    <Card title="Security">
      <ul className="muted"><li>Kosh never asks for or stores bank passwords, UPI PINs or OTPs.</li><li>Only the last 4 digits of account, card and policy numbers are kept.</li>
        <li>Everything in Drive is encrypted with AES-256 using a key derived from your passphrase; the passphrase never leaves your devices.</li>
        <li>The AI assistant only receives masked text or totals, and AI findings always wait for your approval.</li><li>Every change to a transaction is kept in an audit log.</li></ul>
    </Card>
  </Page>
}

/** Asks for the passphrase again (the browser's stored key cannot be read back), then shows the 24 words. */
function RecoveryWords({ onClose }: { onClose: () => void }) {
  const { sync } = useApp()
  const [pass, setPass] = useState(''); const [words, setWords] = useState<string[] | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false)
  const reveal = async () => {
    setBusy(true); setErr('')
    try { await googleToken(sync.clientId, true); setWords(await keyToWords(await LocalDb.exportKey(sync.store, pass))); setPass('') }
    catch (e: any) { setErr(e instanceof WrongPassphrase ? 'That passphrase is not the sync passphrase.' : e.message) } finally { setBusy(false) }
  }
  return <Modal title="Recovery phrase" onClose={onClose}>
    {!words ? <>
      <p>Enter your sync passphrase to see the 24 words that unlock your synced data if the passphrase is ever forgotten. You can also see them on the phone under Sync &amp; archive.</p>
      <Field label="Sync passphrase"><input type="password" autoFocus value={pass} onChange={e => setPass(e.target.value)} onKeyDown={e => e.key === 'Enter' && pass && reveal()} /></Field>
      {err && <p className="err">{err}</p>}
      <footer><span className="grow" /><button className="primary" disabled={!pass || busy} onClick={reveal}>{busy ? 'Checking…' : 'Show words'}</button></footer>
    </> : <>
      <p>Write these on paper, in order, and keep them safe. <b>Anyone with these words can read your Kosh data.</b> Never type them anywhere except Kosh.</p>
      <ol className="words">{words.map((w, i) => <li key={i}>{w}</li>)}</ol>
      <footer><span className="grow" /><button className="primary" onClick={onClose}>Done</button></footer>
    </>}
  </Modal>
}
