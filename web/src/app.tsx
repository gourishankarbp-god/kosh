import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import type { LocalDb } from './db'
import { DriveStore, googleToken, hasToken, forgetToken, AuthRequired, type RemoteStore } from './remote'
import { WrongPassphrase } from './crypto'
import { REVIEW_STATUSES, txns, budgetPcts, setAmountsHidden } from './logic'
import { Toasts, toast } from './toast'

type Sync = { store: RemoteStore; status: string; busy: boolean; needsSignIn: boolean; run: (interactive?: boolean) => Promise<void>; connect: (pass: string) => Promise<void>; connectKey: (raw: Uint8Array) => Promise<void>; clientId: string; setClientId: (s: string) => void }
const Ctx = createContext<{ db: LocalDb; sync: Sync }>(null as any)
export const useApp = () => useContext(Ctx)
/** Re-renders when the local data changes. */
export function useDb() { const { db } = useApp(); useSyncExternalStore(f => db.subscribe(f), () => db.version); return db }

type PageC = ComponentType<{ arg?: string }>
/** Each feature module is loaded on first visit (smaller first load); the service worker caches the chunks for offline use. */
const page = (load: () => Promise<Record<string, any>>, name: string): PageC => lazy(() => load().then(m => ({ default: m[name] })))
const NewTxn = lazy(() => import('./pages/ui').then(m => ({ default: m.TxnEditor })))
const home = () => import('./pages/home'), money = () => import('./pages/money'), plan = () => import('./pages/plan'), invest = () => import('./pages/invest')
const insights = () => import('./pages/insights'), more = () => import('./pages/more'), cloud = () => import('./pages/cloud')
const shared = () => import('./pages/shared'), runwayPage = () => import('./pages/runway')
// Offline: once the app is idle, fetch every page module so the service worker has them all cached.
if (typeof window !== 'undefined') setTimeout(() => [home, money, plan, invest, insights, more, cloud, shared, runwayPage].forEach(f => f().catch(() => {})), 4000)
const ROUTES: [string, string, PageC][] = [
  ['home', 'Home', page(home, 'Home')], ['txns', 'Transactions', page(money, 'Transactions')], ['review', 'Review', page(money, 'Review')], ['accounts', 'Accounts', page(money, 'Accounts')],
  ['cash', 'Cash', page(money, 'Cash')], ['budgets', 'Budgets', page(plan, 'Budgets')], ['recurring', 'Recurring & due', page(plan, 'Recurring')], ['goals', 'Goals', page(plan, 'Goals')],
  ['policies', 'LIC & deposits', page(invest, 'Policies')], ['loans', 'Loans', page(plan, 'Loans')], ['shared', 'Shared', page(shared, 'Shared')], ['runway', 'Runway', page(runwayPage, 'Runway')], ['reports', 'Reports', page(insights, 'Reports')], ['import', 'Import', page(more, 'Import')],
  ['assistant', 'AI assistant', page(insights, 'Assistant')], ['categories', 'Categories & rules', page(more, 'Categories')], ['archive', 'Archive', page(cloud, 'Archive')], ['settings', 'Settings & sync', page(cloud, 'Settings')],
]
/** The sidebar shows these five sections; the pages inside each appear as tabs at the top of the page. Page addresses are unchanged. */
const GROUPS: { id: string; label: string; routes: string[] }[] = [
  { id: 'home', label: 'Home', routes: ['home'] },
  { id: 'money', label: 'Money', routes: ['txns', 'review', 'accounts', 'cash'] },
  { id: 'plan', label: 'Plan', routes: ['budgets', 'recurring', 'goals', 'policies', 'loans', 'shared'] },
  { id: 'insights', label: 'Insights', routes: ['reports', 'runway', 'assistant'] },
  { id: 'manage', label: 'Manage', routes: ['import', 'categories', 'archive', 'settings'] },
]
const routeLabel = (r: string) => ROUTES.find(x => x[0] === r)?.[1] ?? r
const groupOf = (r: string) => GROUPS.find(g => g.routes.includes(r)) ?? GROUPS[0]

function useRoute(): [string, string | undefined] {
  const [h, setH] = useState(location.hash)
  useEffect(() => { const f = () => setH(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  const [r, arg] = h.replace(/^#\/?/, '').split('/')
  return [r || 'home', arg ? decodeURIComponent(arg) : undefined]
}
const DEMO = new URLSearchParams(location.search).has('demo')
export const go = (r: string) => { location.hash = '/' + r }

export function App({ db }: { db: LocalDb }) {
  const [clientId, setCid] = useState(localStorage.getItem('kosh.clientId') || import.meta.env.VITE_GOOGLE_CLIENT_ID || '')
  const [status, setStatus] = useState(db.state.lastSyncAt ? `Last synced ${new Date(db.state.lastSyncAt).toLocaleString('en-IN')}` : 'Not synced yet')
  const [busy, setBusy] = useState(false)
  const [needsSignIn, setNeeds] = useState(db.connected && !hasToken())
  const store = useMemo(() => new DriveStore(() => googleToken(clientId, false)), [clientId])
  const running = useRef(false)

  const run = useCallback(async (interactive = false) => {
    if (!db.connected || running.current) return
    if (!hasToken()) { if (!interactive) { setNeeds(true); return } await googleToken(clientId, true) }
    running.current = true; setBusy(true); setNeeds(false)
    const before = budgetPcts(db)
    try { const r = await db.sync(store); budgetAlerts(before, budgetPcts(db)); setStatus(`Synced ${new Date().toLocaleTimeString('en-IN')} · sent ${r.pushed}, received ${r.pulled}`) }
    catch (e: any) { if (e instanceof AuthRequired) { forgetToken(); setNeeds(true); setStatus('Sign in to Google again') } else setStatus('Sync failed: ' + e.message) }
    finally { running.current = false; setBusy(false) }
  }, [db, store, clientId])

  const connect = useCallback(async (pass: string) => {
    setBusy(true)
    try { await googleToken(clientId, true); const n = await db.connect(store, pass); setStatus(`Connected · received ${n} records`); setNeeds(false) }
    catch (e: any) { throw e instanceof WrongPassphrase ? new Error('That passphrase does not match the one set on your phone.') : e }
    finally { setBusy(false) }
  }, [db, store, clientId])

  const connectKey = useCallback(async (raw: Uint8Array) => {
    setBusy(true)
    try { await googleToken(clientId, true); const n = await db.connectWithKey(store, raw); setStatus(`Recovered · received ${n} records`); setNeeds(false) }
    catch (e: any) { throw e instanceof WrongPassphrase ? new Error('These words are valid but belong to a different Kosh sync key.') : e }
    finally { setBusy(false) }
  }, [db, store, clientId])

  // Battery/CPU friendly: upload ~20 s after the last edit; fetch every 10 min only while this tab is visible.
  useEffect(() => {
    let t: any
    const unsub = db.subscribe(() => { if (db.outbox.size && hasToken()) { clearTimeout(t); t = setTimeout(() => run(), 20_000) } })
    const poll = setInterval(() => { if (document.visibilityState === 'visible' && hasToken()) run() }, 10 * 60_000)
    const remind = () => import('./pages/calendar').then(m => m.billReminders(db)).catch(() => {})
    remind()
    const vis = () => { if (document.visibilityState === 'visible') remind(); if (document.visibilityState === 'visible' && hasToken() && Date.now() - (db.state.lastSyncAt ?? 0) > 5 * 60_000) run() }
    document.addEventListener('visibilitychange', vis)
    return () => { unsub(); clearInterval(poll); clearTimeout(t); document.removeEventListener('visibilitychange', vis) }
  }, [db, run])

  const sync: Sync = { store, status, busy, needsSignIn, run, connect, connectKey, clientId, setClientId: (s: string) => { localStorage.setItem('kosh.clientId', s.trim()); setCid(s.trim()) } }
  const [route, arg] = useRoute()
  const Page = ROUTES.find(r => r[0] === route)?.[2] ?? ROUTES[0][2]
  const [help, setHelp] = useState(false)
  useShortcuts(setHelp)
  const [adding, setAdding] = useState(false)
  useEffect(() => { const f = () => setAdding(true); addEventListener('kosh:new', f); return () => removeEventListener('kosh:new', f) }, [])
  const group = groupOf(route)
  const [lastIn, setLastIn] = useState<Record<string, string>>({})
  useEffect(() => { setLastIn(l => l[group.id] === route ? l : { ...l, [group.id]: route }) }, [group.id, route])
  const [hidden, setHidden] = useState(localStorage.getItem('kosh.privacy') === '1')
  setAmountsHidden(hidden)
  const togglePrivacy = useCallback(() => setHidden(h => { localStorage.setItem('kosh.privacy', h ? '0' : '1'); return !h }), [])
  useEffect(() => { addEventListener('kosh:privacy', togglePrivacy); return () => removeEventListener('kosh:privacy', togglePrivacy) }, [togglePrivacy])
  const [theme, setTheme] = useState(localStorage.getItem('kosh.theme') || 'system')
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('kosh.theme', theme) }, [theme])

  return (
    <Ctx.Provider value={{ db, sync }}>
      <div className="shell">
        <nav className="side">
          <div className="brand">Kosh<button className={'eye' + (hidden ? ' on' : '')} onClick={togglePrivacy} aria-pressed={hidden}
            title={hidden ? 'Show amounts (.)' : 'Hide amounts (.)'} aria-label={hidden ? 'Show amounts' : 'Hide amounts'}>{hidden ? <EyeOff /> : <Eye />}</button></div>
          {GROUPS.map(g => <a key={g.id} href={'#/' + (g.id === group.id ? route : lastIn[g.id] ?? g.routes[0])} className={g.id === group.id ? 'on' : ''}>{g.label}{g.routes.includes('review') && <ReviewBadge />}</a>)}
          <div className="side-foot">
            <button className="link" onClick={() => setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark')}>Theme: {theme}</button>
            <button className="link" onClick={() => setHelp(true)} title="Keyboard shortcuts">Shortcuts (?)</button>
          </div>
        </nav>
        <main>
          {group.routes.length > 1 && <div className="subnav">{group.routes.map(r => <a key={r} href={'#/' + r} className={r === route ? 'on' : ''}>{routeLabel(r)}{r === 'review' && <ReviewBadge />}</a>)}</div>}
          {db.connected && needsSignIn && <div className="banner">Signed out of Google — <button onClick={() => run(true)}>Sign in & sync</button></div>}
          {DEMO && <div className="banner">Demo data — changes are not saved. Remove ?demo from the address to use your own data.</div>}
          {!DEMO && !db.connected && route !== 'settings' && <div className="banner">Not connected yet. <a href="#/settings">Connect to your phone's data</a> (Google Drive + your sync passphrase).</div>}
          <div key={route + (arg ?? '') + (hidden ? ':h' : '')} className="page-anim"><Suspense fallback={<p className="muted">Loading…</p>}><Page arg={arg} /></Suspense></div>
        </main>
        <Toasts />
        {adding && <Suspense fallback={null}><NewTxn onClose={() => setAdding(false)} /></Suspense>}
        {help && <ShortcutHelp onClose={() => setHelp(false)} />}
      </div>
    </Ctx.Provider>
  )
}

/** After a sync, say so when new spending (e.g. an SMS captured on the phone) pushed a budget past 80% or 100%. */
function budgetAlerts(before: Map<string, { pct: number; name: string }>, after: Map<string, { pct: number; name: string }>) {
  for (const [id, a] of after) {
    const b = before.get(id)?.pct ?? 0
    if (a.pct >= 100 && b < 100) toast(`${a.name} budget is used up (${a.pct}%)`, 'bad')
    else if (a.pct >= 80 && b < 80) toast(`${a.name} budget is ${a.pct}% used`, 'warn')
  }
}

function ReviewBadge() {
  const db = useDb(); const n = txns(db).filter(t => REVIEW_STATUSES.includes(t.status)).length
  return n ? <span className="badge">{n}</span> : null
}

/** Keyboard shortcuts (ignored while typing in a field). "g" then a letter jumps to a page. */
export const SHORTCUTS: [string, string, string][] = [
  ['g h', 'Home', 'home'], ['g t', 'Transactions', 'txns'], ['g r', 'Review', 'review'], ['g a', 'Accounts', 'accounts'], ['g b', 'Budgets', 'budgets'],
  ['g c', 'Bills calendar', 'recurring'], ['g s', 'Shared expenses', 'shared'], ['g p', 'Reports', 'reports'], ['g f', 'Cashflow runway', 'runway'], ['g i', 'Import', 'import'], ['g ,', 'Settings', 'settings'],
]
export function shortcutTarget(seq: string): string | undefined { return SHORTCUTS.find(s => s[0] === seq)?.[2] }
function useShortcuts(setHelp: (b: boolean) => void) {
  useEffect(() => {
    let prefix = '', timer: any
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName) || el?.isContentEditable || document.querySelector('.modal')) return
      if (prefix) { const r = shortcutTarget(prefix + ' ' + e.key); prefix = ''; clearTimeout(timer); if (r) { e.preventDefault(); go(r) } return }
      if (e.key === 'g') { prefix = 'g'; timer = setTimeout(() => prefix = '', 1200) }
      else if (e.key === '?') setHelp(true)
      else if (e.key === '/') { const q = document.querySelector<HTMLInputElement>('input[data-search]'); if (q) { e.preventDefault(); q.focus() } else { e.preventDefault(); go('txns') } }
      else if (e.key === 'n') { e.preventDefault(); dispatchEvent(new CustomEvent('kosh:new')) }
      else if (e.key === '.') { e.preventDefault(); dispatchEvent(new CustomEvent('kosh:privacy')) }
    }
    addEventListener('keydown', f); return () => removeEventListener('keydown', f)
  }, [setHelp])
}
function ShortcutHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => { const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [onClose])
  const rows: [string, string][] = [...SHORTCUTS.map(s => [s[0], s[1]] as [string, string]), ['n', 'Add a transaction'], ['/', 'Search transactions'], ['.', 'Hide / show amounts'], ['?', 'This list']]
  return <div className="modal-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}><div className="modal"><header><h3>Keyboard shortcuts</h3><button className="link" onClick={onClose}>✕</button></header>
    <table className="tbl"><tbody>{rows.map(([k, l]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{l}</td></tr>)}</tbody></table></div></div>
}

const Eye = () => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></svg>
const EyeOff = () => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17.9 17.9A10.4 10.4 0 0 1 12 19C5 19 1 12 1 12a18.5 18.5 0 0 1 5.1-5.9M9.9 4.2A9.1 9.1 0 0 1 12 4c7 0 11 7 11 7a18.6 18.6 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M1 1l22 22" /></svg>
