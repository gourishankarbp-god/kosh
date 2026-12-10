import { flushSync } from 'react-dom'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { LocalDb } from './db'
import { DriveStore, googleToken, hasToken, forgetToken, AuthRequired, type RemoteStore } from './remote'
import { WrongPassphrase } from './crypto'
import * as P from './pages/index'
import * as H from './home'
import { REVIEW_STATUSES, txns, budgetPcts, privacy, setPrivacy } from './logic'
import { Toasts, toast } from './toast'

type Sync = { store: RemoteStore; status: string; busy: boolean; needsSignIn: boolean; run: (interactive?: boolean) => Promise<void>; connect: (pass: string, phrase?: string) => Promise<void>; clientId: string; setClientId: (s: string) => void }
const Ctx = createContext<{ db: LocalDb; sync: Sync }>(null as any)
export const useApp = () => useContext(Ctx)
/** Re-renders when the local data changes. */
export function useDb() { const { db } = useApp(); useSyncExternalStore(f => db.subscribe(f), () => db.version); return db }

const ROUTES: [string, string, (p: { arg?: string }) => JSX.Element][] = [
  ['home', 'Home', H.Home], ['insights', 'Insights', H.Insights], ['txns', 'Transactions', P.Transactions], ['review', 'To review', P.Review], ['accounts', 'Accounts', P.Accounts],
  ['cash', 'Cash', P.Cash], ['budgets', 'Budgets', P.Budgets], ['recurring', 'Recurring & due', P.Recurring], ['goals', 'Goals', P.Goals],
  ['policies', 'LIC & deposits', P.Policies], ['loans', 'Loans', P.Loans], ['shared', 'Shared bills', P.Shared], ['reports', 'Reports', P.Reports], ['import', 'Import', P.Import],
  ['assistant', 'AI assistant', P.Assistant], ['categories', 'Categories & rules', P.Categories], ['archive', 'Archive', P.Archive], ['settings', 'Settings & sync', P.Settings],
]
/**
 * Five main destinations (spec §4.1, same as the phone's tabs), then secondary sections. Pages inside a section
 * appear as tabs at the top of the page. Page addresses (#/budgets etc.) are unchanged.
 */
const GROUPS: { id: string; label: string; icon: string; routes: string[]; secondary?: boolean }[] = [
  { id: 'home', label: 'Home', icon: '⌂', routes: ['home'] },
  { id: 'insights', label: 'Insights', icon: '📈', routes: ['insights', 'reports'] },
  { id: 'activity', label: 'Activity', icon: '🧾', routes: ['txns', 'review', 'import'] },
  { id: 'accounts', label: 'Accounts', icon: '👛', routes: ['accounts', 'cash', 'loans'] },
  { id: 'ai', label: 'AI', icon: '✦', routes: ['assistant'] },
  { id: 'plan', label: 'Plan', icon: '', routes: ['budgets', 'recurring', 'goals', 'policies', 'shared'], secondary: true },
  { id: 'manage', label: 'Manage', icon: '', routes: ['categories', 'archive', 'settings'], secondary: true },
]
/** Privacy toggle: hides amounts on Home, Insights and Accounts (remembered in this browser). */
const HideCtx = createContext<{ hide: boolean; toggle: () => void }>({ hide: false, toggle: () => {} })
export const useHide = () => useContext(HideCtx)
const routeLabel = (r: string) => ROUTES.find(x => x[0] === r)?.[1] ?? r
const groupOf = (r: string) => GROUPS.find(g => g.routes.includes(r)) ?? GROUPS[0]

/** Hash routing. Changes run inside a View Transition (where the browser supports it) so pages glide instead of jumping. */
function useRoute(): [string, string | undefined] {
  const [h, setH] = useState(location.hash)
  useEffect(() => {
    let prev = location.hash
    const f = () => {
      const next = location.hash
      const deeper = next.split('/').length > prev.split('/').length; prev = next
      const vt = (document as any).startViewTransition
      if (!vt || matchMedia('(prefers-reduced-motion: reduce)').matches) return setH(next)
      document.documentElement.style.setProperty('--vt-dir', deeper ? '-14px' : '14px')
      vt.call(document, () => flushSync(() => setH(next)))
    }
    addEventListener('hashchange', f); return () => removeEventListener('hashchange', f)
  }, [])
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

  const connect = useCallback(async (pass: string, phrase?: string) => {
    setBusy(true)
    try { await googleToken(clientId, true); const n = phrase ? await db.connectWithPhrase(store, phrase) : await db.connect(store, pass); setStatus(`Connected · received ${n} records`); setNeeds(false) }
    catch (e: any) { throw e instanceof WrongPassphrase ? new Error(phrase ? 'Those words do not unlock this Kosh data.' : 'That passphrase does not match the one set on your phone.') : e }
    finally { setBusy(false) }
  }, [db, store, clientId])

  // Battery/CPU friendly: upload ~20 s after the last edit; fetch every 10 min only while this tab is visible.
  useEffect(() => {
    let t: any
    const unsub = db.subscribe(() => { if (db.outbox.size && hasToken()) { clearTimeout(t); t = setTimeout(() => run(), 20_000) } })
    const poll = setInterval(() => { if (document.visibilityState === 'visible' && hasToken()) run() }, 10 * 60_000)
    const vis = () => { if (document.visibilityState === 'visible' && hasToken() && Date.now() - (db.state.lastSyncAt ?? 0) > 5 * 60_000) run() }
    document.addEventListener('visibilitychange', vis)
    return () => { unsub(); clearInterval(poll); clearTimeout(t); document.removeEventListener('visibilitychange', vis) }
  }, [db, run])

  const sync: Sync = { store, status, busy, needsSignIn, run, connect, clientId, setClientId: (s: string) => { localStorage.setItem('kosh.clientId', s.trim()); setCid(s.trim()) } }
  const [route, arg] = useRoute()
  const Page = ROUTES.find(r => r[0] === route)?.[2] ?? H.Home
  const group = groupOf(route)
  const [lastIn, setLastIn] = useState<Record<string, string>>({})
  useEffect(() => { setLastIn(l => l[group.id] === route ? l : { ...l, [group.id]: route }) }, [group.id, route])
  const [theme, setTheme] = useState(localStorage.getItem('kosh.theme') || 'system')
  const [hidden, setHidden] = useState(privacy.on)
  const togglePrivacy = useCallback(() => { setPrivacy(!privacy.on); setHidden(privacy.on) }, [])
  const [adding, setAdding] = useState(false)
  // Keyboard shortcuts (not while typing): n = new transaction, / = search transactions, p = hide/show amounts, g then h/t/r/b = go to Home/Transactions/Review/Budgets.
  useEffect(() => {
    let g = 0
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (e.metaKey || e.ctrlKey || e.altKey || el.closest('input, textarea, select, [contenteditable=true]') || document.querySelector('.modal')) return
      if (Date.now() - g < 1200) { const r = ({ h: 'home', t: 'txns', r: 'review', b: 'budgets' } as Record<string, string>)[e.key]; g = 0; if (r) { e.preventDefault(); go(r) }; return }
      if (e.key === 'g') { g = Date.now(); return }
      if (e.key === 'n') { e.preventDefault(); setAdding(true) }
      else if (e.key === 'p') { e.preventDefault(); togglePrivacy() }
      else if (e.key === '/') { e.preventDefault(); go('txns'); setTimeout(() => (document.querySelector('[data-search]') as HTMLInputElement | null)?.focus(), 60) }
    }
    addEventListener('keydown', f); return () => removeEventListener('keydown', f)
  }, [togglePrivacy])
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('kosh.theme', theme) }, [theme])
  const link = (g: typeof GROUPS[number]) => <a key={g.id} href={'#/' + (g.id === group.id ? route : lastIn[g.id] ?? g.routes[0])} className={(g.id === group.id ? 'on' : '') + (g.secondary ? ' sec' : '')}
    aria-current={g.id === group.id ? 'page' : undefined}>{g.icon && <span className="ico" aria-hidden>{g.icon}</span>}<span className="lbl">{g.label}</span>{g.routes.includes('review') && <ReviewBadge />}</a>

  return (
    <Ctx.Provider value={{ db, sync }}>
    <HideCtx.Provider value={{ hide: hidden, toggle: togglePrivacy }}>
      <div className="shell">
        <nav className="side" aria-label="Main">
          <div className="brand">Kosh</div>
          <div className="primary-nav">{GROUPS.filter(g => !g.secondary).map(link)}</div>
          <div className="side-sec"><small className="muted">More</small>{GROUPS.filter(g => g.secondary).map(link)}</div>
          <button className={'eye' + (hidden ? ' on' : '')} onClick={togglePrivacy} title="Hide or show amounts (p)" aria-pressed={hidden}>{hidden ? '◉ Amounts hidden' : '◎ Hide amounts'}</button>
          <div className="side-foot">
            <button className="link" onClick={() => setAdding(true)} title="New transaction (n)">+ Add transaction</button>
            <button className="link" onClick={() => setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark')}>Theme: {theme}</button>
          </div>
        </nav>
        <main>
          <nav className="mobile-more" aria-label="More">{GROUPS.filter(g => g.secondary).flatMap(g => g.routes).map(r => <a key={r} href={'#/' + r} className={r === route ? 'on' : ''}>{routeLabel(r)}</a>)}
            <button className="link" onClick={() => setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark')}>Theme: {theme}</button></nav>
          {group.routes.length > 1 && <div className="subnav">{group.routes.map(r => <a key={r} href={'#/' + r} className={r === route ? 'on' : ''}>{routeLabel(r)}{r === 'review' && <ReviewBadge />}</a>)}</div>}
          {db.connected && needsSignIn && <div className="banner">Signed out of Google — <button onClick={() => run(true)}>Sign in & sync</button></div>}
          {DEMO && <div className="banner">Demo data — changes are not saved. Remove ?demo from the address to use your own data.</div>}
          {!DEMO && !db.connected && route !== 'settings' && <div className="banner">Not connected yet. <a href="#/settings">Connect to your phone's data</a> (Google Drive + your sync passphrase).</div>}
          <div key={route + (arg ?? '') + (hidden ? ':h' : '')} className="page-anim"><Page arg={arg} /></div>
        </main>
        {adding && <P.TxnEditor onClose={() => setAdding(false)} />}
        <Toasts />
      </div>
    </HideCtx.Provider>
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
