import { useState } from 'react'
import { useDb } from '../app'
import { accounts, categories, categoryPath, fmtDay, fromIstDate, istDate, money, txns, type Account, type Category, type Txn } from '../logic'
import { applyMap, csvRows, guessMap, readStatement, usableMap, xlsxRows, type ColumnMap, type StmtRow } from '../statement'
import { readReceipt } from '../receipt'
import { importRows, readScreenshot } from '../importer'
import { Card, Page, Modal, Field, CategorySelect, AccountSelect, TxnEditor } from './ui'

// ====================================================================== Import
export function Import() {
  const db = useDb()
  const [rows, setRows] = useState<StmtRow[] | null>(null); const [acct, setAcct] = useState<string | null>(null); const [msg, setMsg] = useState(''); const [pw, setPw] = useState(''); const [file, setFile] = useState<File | null>(null)
  const [table, setTable] = useState<unknown[][] | null>(null); const [map, setMap] = useState<ColumnMap | null>(null); const [mapping, setMapping] = useState(false)
  const [shot, setShot] = useState<{ t: Partial<Txn>; file?: File } | null>(null)
  const load = async (f: File, password?: string) => {
    setFile(f); setMsg('Reading…'); setRows(null); setTable(null); setMap(null); setMapping(false)
    const name = f.name.toLowerCase()
    try {
      if (!name.endsWith('.pdf')) {
        // Tables: guess the columns, and let the owner correct them.
        const t = /\.(xlsx|xls|ods)$/.test(name) ? await xlsxRows(await f.arrayBuffer()) : csvRows(await f.text())
        const g = guessMap(t); setTable(t)
        if (g && usableMap(g)) { setMap(g); const r = applyMap(t, g); setRows(r); setMsg(r.length ? '' : 'No transactions found with the guessed columns — choose the columns below.'); if (!r.length) setMapping(true) }
        else { setMap(blankMap(t)); setMapping(true); setMsg('Kosh could not recognise this layout. Tell it which column is which below.') }
        return
      }
      const r = await readStatement(f, password); setRows(r); setMsg(r.length ? '' : 'No transactions found in this file. If it is a scanned PDF, download the CSV/Excel version from net banking instead.')
    }
    catch (e: any) { setMsg(e?.name === 'PasswordException' ? 'This PDF is password-protected. Enter its password (often your customer ID or date of birth) and read again.' : 'Could not read: ' + e.message) }
  }
  const run = async () => {
    const a = acct && db.get<Account>('accounts', acct); if (!a || !rows) return
    setMsg('Importing…'); const r = await importRows(db, rows, a); setRows(null); setTable(null); setMapping(false)
    setMsg(`Done: ${r.saved} saved, ${r.review} waiting in Review, ${r.merged} matched entries already captured by SMS, ${r.skipped} already imported.`)
  }
  const ocr = async (f: File) => {
    setMsg('Reading the screenshot on this computer…')
    try { const r = await readScreenshot(f); setMsg(''); setShot({ t: { amountPaise: r.amountPaise ?? undefined, dateMillis: r.date ? fromIstDate(r.date) : fromIstDate(istDate(Date.now())), merchantName: r.payee, status: 'NEEDS_REVIEW', sources: 'SHARED', confidence: 60, note: 'From screenshot', type: 'EXPENSE', method: 'UPI' } }) }
    catch (e: any) { setMsg('Could not read the image: ' + e.message) }
  }
  const receipt = async (f: File) => {
    setMsg('Reading the receipt on this computer…')
    try {
      const r = await readReceipt(f)
      setMsg(r.totalPaise ? '' : 'Could not find the total — type it in.')
      setShot({ file: f, t: { amountPaise: r.totalPaise ?? undefined, dateMillis: fromIstDate(r.date ?? istDate(Date.now())), merchantName: r.merchant, note: 'From receipt', type: 'EXPENSE', method: 'CARD', status: 'POSTED', sources: 'MANUAL' } })
    } catch (e: any) { setMsg('Could not read the image: ' + e.message) }
  }
  return <Page title="Import">
    <Card title="Bank or card statement">
      <p>CSV, Excel (.xlsx/.xls) or PDF statements from any bank, or an export from another money app. Files are read in this browser — nothing is uploaded except the resulting (encrypted) transactions. Entries already captured from SMS on your phone are matched, not doubled.</p>
      <div className="row"><input type="file" accept=".csv,.txt,.xlsx,.xls,.ods,.pdf" onChange={e => e.target.files?.[0] && load(e.target.files[0])} />
        {file?.name.toLowerCase().endsWith('.pdf') && <><input placeholder="PDF password (if any)" type="password" value={pw} onChange={e => setPw(e.target.value)} /><button onClick={() => file && load(file, pw)}>Read again</button></>}
        {table && map && !mapping && <button className="link" onClick={() => setMapping(true)}>Wrong columns? Choose them</button>}</div>
      {table && map && mapping && <ColumnWizard table={table} map={map} onChange={m => { setMap(m); const r = applyMap(table, m); setRows(r); setMsg(r.length ? "" : "No rows read with these columns yet.") }} />}
      {rows && rows.length > 0 && <>
        <div className="row"><b>{rows.length} rows</b> · Account: <AccountSelect value={acct} onChange={setAcct} empty="Choose the account" kinds={['BANK', 'CARD', 'WALLET']} /><button className="primary" disabled={!acct} onClick={run}>Import</button></div>
        <table className="tbl small"><thead><tr><th>Date</th><th>Narration</th><th className="r">Money out</th><th className="r">Money in</th></tr></thead>
          <tbody>{rows.slice(0, 40).map((r, i) => <tr key={i}><td>{fmtDay(r.dateMillis)}</td><td>{r.narration}</td><td className="r">{r.debit ? money(r.amountPaise) : ''}</td><td className="r">{r.debit ? '' : money(r.amountPaise)}</td></tr>)}</tbody></table>
        {rows.length > 40 && <p className="muted">…and {rows.length - 40} more.</p>}</>}
    </Card>
    <Card title="Photo of a shop receipt"><p>Kosh reads the shop name, date and total in this browser (Tesseract) and fills in a new expense for you to check. The photo is kept with the transaction, encrypted in your Drive.</p>
      <input type="file" accept="image/*" capture="environment" onChange={e => { e.target.files?.[0] && receipt(e.target.files[0]); e.target.value = '' }} /></Card>
    <Card title="Screenshot of a payment"><p>UPI receipts, card alerts, bills. Text is read in this browser (Tesseract); you confirm the details before saving.</p>
      <input type="file" accept="image/*" onChange={e => { e.target.files?.[0] && ocr(e.target.files[0]); e.target.value = '' }} /></Card>
    {msg && <p className="note">{msg}</p>}
    {shot && <TxnEditor initial={shot.t} attach={shot.file} onClose={() => setShot(null)} />}
  </Page>
}

const blankMap = (t: unknown[][]): ColumnMap => {
  const header = t.findIndex(r => r.filter(c => String(c ?? '').trim()).length >= 2)
  return { header, date: -1, desc: -1, debit: -1, credit: -1, amount: -1, drcr: -1, ref: -1, signed: false }
}

const ROLES: [keyof ColumnMap, string][] = [['date', 'Date'], ['desc', 'Description'], ['debit', 'Money out'], ['credit', 'Money in'], ['amount', 'Single amount'], ['drcr', 'Dr/Cr marker'], ['ref', 'Reference']]

/** Lets the owner say which column is which, with a live preview of the first rows. */
function ColumnWizard({ table, map, onChange }: { table: unknown[][]; map: ColumnMap; onChange: (m: ColumnMap) => void }) {
  const width = Math.max(0, ...table.slice(0, 50).map(r => r.length))
  const head = map.header >= 0 ? table[map.header] ?? [] : []
  const colName = (i: number) => `${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}${String(head[i] ?? '').trim() ? ' · ' + String(head[i]).trim().slice(0, 24) : ''}`
  const set = (p: Partial<ColumnMap>) => onChange({ ...map, ...p })
  const sample = table.slice(map.header + 1, map.header + 6)
  return <div className="wizard">
    <p><b>Which column is which?</b> Pick the date and description, then either separate “money out” / “money in” columns or a single amount column.</p>
    <div className="grid2">
      <Field label="Header row (the row with column names)"><select value={map.header} onChange={e => set({ header: +e.target.value })}>
        <option value={-1}>No header row</option>{table.slice(0, 30).map((r, i) => <option key={i} value={i}>Row {i + 1}: {r.map(c => String(c ?? '')).join(' | ').slice(0, 60)}</option>)}</select></Field>
      {ROLES.map(([k, label]) => <Field key={k} label={label}><select value={map[k] as number} onChange={e => set({ [k]: +e.target.value } as Partial<ColumnMap>)}>
        <option value={-1}>—</option>{Array.from({ length: width }, (_, i) => <option key={i} value={i}>{colName(i)}</option>)}</select></Field>)}
    </div>
    {map.amount >= 0 && <label className="check"><input type="checkbox" checked={map.signed} onChange={e => set({ signed: e.target.checked })} /> Amounts are negative for money out and positive for money in</label>}
    {!usableMap(map) && <p className="err">Choose at least the date column and an amount column.</p>}
    <table className="tbl small"><thead><tr>{Array.from({ length: width }, (_, i) => <th key={i}>{colName(i)}</th>)}</tr></thead>
      <tbody>{sample.map((r, i) => <tr key={i}>{Array.from({ length: width }, (_, j) => <td key={j}>{String(r[j] ?? '')}</td>)}</tr>)}</tbody></table>
  </div>
}

// ====================================================================== Categories & rules
export function Categories() {
  const db = useDb()
  const [tab, setTab] = useState<'cats' | 'merchants' | 'keywords'>('cats')
  const all = db.rows<Category>('categories').sort((a, b) => a.sortOrder - b.sortOrder)
  const tops = all.filter(c => !c.parentId)
  const cats = categories(db)
  const used = new Map<string, number>(); txns(db).forEach(t => t.categoryId && used.set(t.categoryId, (used.get(t.categoryId) ?? 0) + 1))
  const [edit, setEdit] = useState<{ c?: Category; parent?: Category; name: string; fixed: boolean; hidden: boolean } | null>(null)
  const [q, setQ] = useState('')
  const [kw, setKw] = useState<{ uid?: string; keyword: string; categoryId: string | null } | null>(null)

  const saveCat = () => {
    if (!edit || !edit.name.trim()) return
    if (edit.c) db.put('categories', { name: edit.name.trim(), isFixed: edit.fixed ? 1 : 0, hidden: edit.hidden ? 1 : 0 }, edit.c.id)
    else {
      const slug = edit.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom'
      let id = edit.parent ? `${edit.parent.id}.${slug}` : slug; let n = 2
      while (cats.has(id)) id = `${edit.parent ? edit.parent.id + '.' : ''}${slug}${n++}`
      db.put('categories', { id, name: edit.name.trim(), parentId: edit.parent?.id ?? null, kind: edit.parent?.kind ?? 'EXPENSE', icon: edit.parent?.icon ?? 'category',
        sortOrder: Math.max(0, ...all.map(c => c.sortOrder)) + 1, hidden: 0, isFixed: edit.fixed ? 1 : 0 })
    }
    setEdit(null)
  }
  const merchants = db.rows('merchants').filter(m => !q || String(m.displayName).toLowerCase().includes(q.toLowerCase())).sort((a, b) => String(a.displayName).localeCompare(b.displayName))
  const keywords = db.rows('keyword_rules').sort((a, b) => a.sortOrder - b.sortOrder)

  return <Page title="Categories & rules" actions={tab === 'cats' ? <button className="primary" onClick={() => setEdit({ name: '', fixed: false, hidden: false })}>+ New category</button> : tab === 'keywords' ? <button className="primary" onClick={() => setKw({ keyword: '', categoryId: null })}>+ New keyword</button> : undefined}>
    <div className="tabs"><button className={tab === 'cats' ? 'on' : ''} onClick={() => setTab('cats')}>Categories</button><button className={tab === 'merchants' ? 'on' : ''} onClick={() => setTab('merchants')}>Merchant rules</button><button className={tab === 'keywords' ? 'on' : ''} onClick={() => setTab('keywords')}>Keyword rules</button></div>
    {tab === 'cats' && <>
      <p className="muted">Rename, add subcategories, hide ones you don't use, and mark fixed costs (rent, bills, insurance) for the recurring-expense ratio. Changes sync to your phone.</p>
      {tops.map(t => <Card key={t.id} title={<>{t.name}{t.hidden ? <small className="tag">hidden</small> : null}{t.isFixed ? <small className="tag">fixed</small> : null} <small className="muted">· {({ EXPENSE: 'spending', INCOME: 'income', TRANSFER: 'transfer', INVESTMENT: 'investment' } as any)[t.kind] ?? t.kind}</small></>}
        actions={<><button className="link" onClick={() => setEdit({ c: t, name: t.name, fixed: !!t.isFixed, hidden: !!t.hidden })}>Edit</button><button onClick={() => setEdit({ parent: t, name: '', fixed: false, hidden: false })}>+ Subcategory</button></>}>
        <div className="chips">{all.filter(c => c.parentId === t.id).map(c => <button key={c.id} className={'chip' + (c.hidden ? ' off' : '')} onClick={() => setEdit({ c, name: c.name, fixed: !!c.isFixed, hidden: !!c.hidden })}>{c.name}{c.isFixed ? ' · fixed' : ''}{used.get(c.id) ? <small> {used.get(c.id)}</small> : null}</button>)}</div>
      </Card>)}
    </>}
    {tab === 'merchants' && <>
      <p className="muted">Which category each merchant goes to. Changing one here also applies to new transactions on your phone.</p>
      <input placeholder="Search merchants" value={q} onChange={e => setQ(e.target.value)} />
      <Card><table className="tbl"><thead><tr><th>Merchant</th><th>Category</th><th>Set by</th></tr></thead><tbody>{merchants.slice(0, 300).map(m => <tr key={m.uid}>
        <td>{m.displayName}</td><td><CategorySelect value={m.categoryId} onChange={v => db.put('merchants', { categoryId: v, source: 'USER' }, m.uid)} /></td><td className="muted">{m.source === 'USER' ? 'you' : 'built-in'}</td></tr>)}</tbody></table></Card>
    </>}
    {tab === 'keywords' && <>
      <p className="muted">Used when the merchant is unknown: if a message or statement line contains the word, it gets this category. Checked top to bottom.</p>
      <Card><table className="tbl"><tbody>{keywords.map(k => <tr key={k.uid} className="click" onClick={() => setKw({ uid: k.uid, keyword: k.keyword, categoryId: k.categoryId })}><td>{k.keyword}</td><td>{categoryPath(k.categoryId, cats)}</td></tr>)}</tbody></table></Card>
    </>}
    {edit && <Modal title={edit.c ? 'Edit category' : edit.parent ? `New subcategory of ${edit.parent.name}` : 'New category'} onClose={() => setEdit(null)}>
      <Field label="Name"><input autoFocus value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={edit.fixed} onChange={e => setEdit({ ...edit, fixed: e.target.checked })} /> Fixed / recurring cost (rent, bills, insurance, EMIs)</label>
      {edit.c && <label className="check"><input type="checkbox" checked={edit.hidden} onChange={e => setEdit({ ...edit, hidden: e.target.checked })} /> Hide from pickers (existing transactions keep it)</label>}
      {edit.c && used.get(edit.c.id) ? <p className="muted">{used.get(edit.c.id)} transaction(s) use this category.</p> : null}
      <footer><span className="grow" /><button className="primary" onClick={saveCat}>Save</button></footer>
    </Modal>}
    {kw && <Modal title={kw.uid ? 'Keyword rule' : 'New keyword rule'} onClose={() => setKw(null)}>
      <Field label="Word or phrase"><input autoFocus value={kw.keyword} onChange={e => setKw({ ...kw, keyword: e.target.value })} placeholder="e.g. petrol" /></Field>
      <Field label="Category"><CategorySelect value={kw.categoryId} onChange={v => setKw({ ...kw, categoryId: v })} allowEmpty={false} /></Field>
      <footer>{kw.uid && <button className="danger" onClick={() => { db.remove('keyword_rules', kw.uid!); setKw(null) }}>Delete</button>}<span className="grow" />
        <button className="primary" disabled={!kw.keyword.trim() || !kw.categoryId} onClick={() => { db.put('keyword_rules', { keyword: kw.keyword.trim().toLowerCase(), categoryId: kw.categoryId, sortOrder: kw.uid ? db.get('keyword_rules', kw.uid)?.sortOrder : Math.max(0, ...keywords.map(k => k.sortOrder)) + 1 }, kw.uid ?? `kw:${kw.keyword.trim().toLowerCase()}`); setKw(null) }}>Save</button></footer>
    </Modal>}
  </Page>
}
