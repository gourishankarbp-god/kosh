import { useState } from 'react'
import { useApp, useDb } from '../app'
import type { LocalDb } from '../db'
import type { RemoteStore } from '../remote'
import { toast } from '../toast'

/** Saves a receipt/bill file on a transaction: encrypted into Drive (doc-<key>.kosh) + an attachments record. */
export async function attachFile(db: LocalDb, store: RemoteStore, txnUid: string, file: File) {
  if (!db.connected) throw new Error('connect sync first (Manage › Settings & sync) so the photo can be kept in your Drive')
  const fileKey = 'att-' + crypto.randomUUID()
  await db.uploadDocument(store, fileKey, new Uint8Array(await file.arrayBuffer()))
  db.put('attachments', { transactionId: txnUid, name: file.name || 'receipt.jpg', mime: file.type || 'image/jpeg', sizeBytes: file.size, fileKey, addedAt: Date.now() })
}

export function Attachments({ txnUid }: { txnUid: string }) {
  const db = useDb(); const { sync } = useApp()
  const list = db.rows('attachments').filter(a => a.transactionId === txnUid)
  const [busy, setBusy] = useState(false)
  const open = async (a: any) => {
    const w = window.open('', '_blank')
    try {
      const bytes = await db.downloadDocument(sync.store, a.fileKey)
      if (!bytes) { w?.close(); return toast('That file is not in Drive yet — open it on the phone that attached it, then sync.', 'warn') }
      const url = URL.createObjectURL(new Blob([bytes], { type: a.mime }))
      if (w) w.location.href = url; else location.href = url
    } catch (e: any) { w?.close(); toast('Could not open: ' + e.message, 'bad') }
  }
  return <div className="attach">
    <b>Receipts & bills</b>{' '}
    <label className="link">{busy ? 'Saving…' : '+ attach'}<input type="file" accept="image/*,application/pdf" hidden onChange={async e => {
      const f = e.target.files?.[0]; if (!f) return; setBusy(true)
      try { await attachFile(db, sync.store, txnUid, f); toast('Attached') } catch (er: any) { toast('Not attached: ' + er.message, 'bad') } finally { setBusy(false) }
    }} /></label>
    {list.map(a => <div key={a.uid} className="row"><button className="link" onClick={() => open(a)}>{a.name}</button><small className="muted">{Math.max(1, Math.round(a.sizeBytes / 1024))} KB</small>
      <button className="link" onClick={() => { if (confirm('Remove this attachment?')) db.remove('attachments', a.uid) }}>remove</button></div>)}
  </div>
}
