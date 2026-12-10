/**
 * Kosh 2.0 AI: everything runs on this device. No API keys, nothing is sent to any AI service.
 *
 *  - LocalLlmProvider: an open model (Qwen 2.5, Apache-2.0) run by WebLLM in a Web Worker on the GPU (WebGPU).
 *    It is downloaded once from Hugging Face into the browser cache; your data never leaves the browser.
 *  - With no model (or no WebGPU), every agent still works with deterministic rules — same tools, plain answers.
 *  - The model can only call read-only tools (below), so numbers come from your data, not from the model.
 * Same tools, prompts and JSON contract as the phone (ai/LocalAi.kt).
 */
import type { LocalDb } from './db'
import {
  accounts, addMonths, balanceOf, byTopCategory, categories, categoryPath, counted, expenseLines, flows, fromIstDate, istDate, monthLabel,
  monthRange, monthTotals, money as fmt, thisMonth, txns, type Txn,
} from './logic'
import { investmentReturns, monthCalendar } from './v2'
import { istMonth } from './db'

// ====================================================================== provider
export type LlmState =
  | { kind: 'NotDownloaded' } | { kind: 'Downloading'; progress: number; text: string } | { kind: 'Initializing' }
  | { kind: 'Ready'; model: string } | { kind: 'Unsupported'; reason: string } | { kind: 'Error'; msg: string }

export interface LocalLlmProvider {
  state: LlmState
  /** Chat completion; resolves with the full reply. */
  generate(system: string, messages: { role: 'user' | 'assistant'; content: string }[], opts?: { json?: boolean; maxTokens?: number }): Promise<string>
}

export const MODELS = [
  { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 1.5B (recommended)', sizeMb: 1630, note: 'Better answers. About 1.6 GB download, needs ~2 GB of graphics memory.' },
  { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', label: 'Qwen 2.5 0.5B (small)', sizeMb: 950, note: 'Faster and lighter, simpler answers. About 1 GB.' },
  { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', label: 'Llama 3.2 1B', sizeMb: 880, note: 'About 0.9 GB. Llama 3.2 community licence.' },
]
const MODEL_KEY = 'kosh.localModel'

type Listener = (s: LlmState) => void
/** WebLLM in a dedicated worker (web/src/ai.worker.ts) so the page never freezes while the model thinks. */
class WebLlm implements LocalLlmProvider {
  state: LlmState = { kind: 'NotDownloaded' }
  private engine: any = null
  private listeners = new Set<Listener>()
  private loading: Promise<void> | null = null
  get modelId() { try { return localStorage.getItem(MODEL_KEY) || '' } catch { return '' } }
  set modelId(v: string) { try { v ? localStorage.setItem(MODEL_KEY, v) : localStorage.removeItem(MODEL_KEY) } catch { /* ignore */ } }

  subscribe(f: Listener) { this.listeners.add(f); return () => { this.listeners.delete(f) } }
  private set(s: LlmState) { this.state = s; this.listeners.forEach(f => f(s)) }

  supported(): string | null {
    if (typeof navigator === 'undefined' || !(navigator as any).gpu) return 'This browser has no WebGPU, so a local model cannot run here. Use a recent Chrome or Edge on a computer. Everything else (and the rule-based answers) still works.'
    return null
  }

  /** Is the chosen model already in this browser's cache? Then it loads without downloading. */
  async isCached(id = this.modelId): Promise<boolean> {
    if (!id) return false
    try { const w = await import('@mlc-ai/web-llm'); return await w.hasModelInCache(id) } catch { return false }
  }

  /** Downloads (first time) and starts the model. Safe to call again; runs once. */
  load(id = this.modelId || MODELS[0].id): Promise<void> {
    const why = this.supported(); if (why) { this.set({ kind: 'Unsupported', reason: why }); return Promise.resolve() }
    if (this.engine && this.state.kind === 'Ready' && this.modelId === id) return Promise.resolve()
    if (this.loading) return this.loading
    this.modelId = id
    this.loading = (async () => {
      try {
        this.set({ kind: 'Downloading', progress: 0, text: 'Starting…' })
        const w = await import('@mlc-ai/web-llm')
        const worker = new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module' })
        this.engine = await w.CreateWebWorkerMLCEngine(worker, id, {
          initProgressCallback: (p: { progress: number; text: string }) => this.set(p.progress >= 1 ? { kind: 'Initializing' } : { kind: 'Downloading', progress: p.progress, text: p.text }),
        })
        this.set({ kind: 'Ready', model: id })
      } catch (e: any) { this.engine = null; this.set({ kind: 'Error', msg: String(e?.message ?? e) }) }
      finally { this.loading = null }
    })()
    return this.loading
  }

  async unload() { try { await this.engine?.unload() } catch { /* ignore */ } this.engine = null; this.set({ kind: 'NotDownloaded' }) }

  /** Removes the downloaded model files from this browser. */
  async remove() {
    const id = this.modelId; await this.unload()
    if (id) { try { const w = await import('@mlc-ai/web-llm'); await w.deleteModelAllInfoInCache(id) } catch { /* ignore */ } }
    this.modelId = ''
  }

  async generate(system: string, messages: { role: 'user' | 'assistant'; content: string }[], opts: { json?: boolean; maxTokens?: number } = {}) {
    if (!this.engine) throw new Error('The local model is not loaded.')
    const r = await this.engine.chat.completions.create({
      messages: [{ role: 'system', content: system }, ...messages], temperature: 0.1, max_tokens: opts.maxTokens ?? 512,
      ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
    })
    return String(r.choices?.[0]?.message?.content ?? '')
  }
}
export const llm = new WebLlm()
/** The model if it is ready, else null (agents then use rules). */
export const readyLlm = (): LocalLlmProvider | null => (llm.state.kind === 'Ready' ? llm : null)

// ====================================================================== read-only tools
const rupees = (p: number) => Math.round(p) / 100
const clampDate = (s: unknown, fallback: string) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fallback)

export const TOOLS = {
  getSpendingByCategory(db: LocalDb, a: { startDate?: string; endDate?: string }) {
    const today = istDate(Date.now()); const start = clampDate(a.startDate, today.slice(0, 8) + '01'); const end = clampDate(a.endDate, today)
    const from = fromIstDate(start, 0), to = fromIstDate(end, 0) + 86_400_000 - 1; const cats = categories(db)
    const m = new Map<string, number>()
    for (const l of expenseLines(db, txns(db).filter(t => t.dateMillis >= from && t.dateMillis <= to))) {
      const top = cats.get(l.categoryId)?.parentId ?? l.categoryId.split('.')[0]; const name = cats.get(top)?.name ?? top
      m.set(name, (m.get(name) ?? 0) + l.amountPaise)
    }
    return { startDate: start, endDate: end, currency: 'INR', totalSpent: rupees([...m.values()].reduce((s, v) => s + v, 0)),
      byCategory: [...m.entries()].sort((x, y) => y[1] - x[1]).map(([category, v]) => ({ category, amount: rupees(v) })) }
  },
  getAccountBalances(db: LocalDb) {
    const f = flows(db)
    return { currency: 'INR', accounts: accounts(db).map(a => ({ name: a.name, kind: a.kind, balance: rupees(a.kind === 'CARD' ? -balanceOf(a, f) : balanceOf(a, f)), note: a.kind === 'CARD' ? 'amount owed' : undefined })) }
  },
  searchTransactions(db: LocalDb, a: { query?: string; limit?: number }) {
    const q = String(a.query ?? '').toLowerCase().trim(); const limit = Math.min(20, Math.max(1, Number(a.limit) || 10)); const cats = categories(db)
    const list = txns(db).filter(t => counted(t) && (!q || [t.merchantName, t.note, categoryPath(t.categoryId, cats)].some(x => String(x ?? '').toLowerCase().includes(q))))
      .sort((x, y) => y.dateMillis - x.dateMillis).slice(0, limit)
    return { query: q, results: list.map(t => ({ date: istDate(t.dateMillis), type: t.type, payee: t.merchantName ?? '', category: categoryPath(t.categoryId, cats), amount: rupees(t.amountPaise) })) }
  },
  getUpcomingBills(db: LocalDb, a: { daysAhead?: number }) {
    const days = Math.min(366, Math.max(1, Number(a.daysAhead) || 30)); const today = istDate(Date.now()); const until = istDate(Date.now() + days * 86_400_000)
    const items = [thisMonth(), addMonths(thisMonth(), 1), addMonths(thisMonth(), 2), ...Array.from({ length: Math.ceil(days / 30) }, (_, i) => addMonths(thisMonth(), i + 3))]
      .filter((v, i, arr) => arr.indexOf(v) === i).flatMap(m => monthCalendar(db, m)).filter(x => x.date >= today && x.date <= until && x.kind !== 'income')
    return { from: today, to: until, bills: items.map(x => ({ date: x.date, name: x.name, kind: x.kind, amount: rupees(x.amountPaise) })), total: rupees(items.reduce((s, x) => s + x.amountPaise, 0)) }
  },
  getPortfolioSummary(db: LocalDb) {
    const invs = db.rows('investments').filter(i => ['LIC', 'INSURANCE', 'BOND', 'FD', 'RD'].includes(i.kind))
    const rows = invs.map(i => { const r = investmentReturns(db, i); return { name: String(i.name).replace(/\d{4,}/g, '••'), kind: i.kind, status: i.status, paidIn: rupees(r?.paid ?? 0), expectedBack: rupees(r?.received ?? 0), xirrPercent: r?.xirr != null ? Math.round(r.xirr * 10000) / 100 : null } })
    const paid = rows.reduce((s, r) => s + r.paidIn, 0)
    return { note: 'Only LIC, insurance, bonds and deposits are tracked (amounts paid, no market value).', totalPaidIn: Math.round(paid * 100) / 100, holdings: rows }
  },
} as const
export type ToolName = keyof typeof TOOLS
export const TOOL_SPEC = `Tools (read-only, they return JSON from the user's own records):
- getSpendingByCategory {"startDate":"yyyy-MM-dd","endDate":"yyyy-MM-dd"}: spending per category in that period
- getAccountBalances {}: current balance of each account (cards show amount owed)
- searchTransactions {"query":"text","limit":10}: recent matching transactions (max 20)
- getUpcomingBills {"daysAhead":30}: bills, EMIs, premiums and loan dates due soon
- getPortfolioSummary {}: LIC/insurance/bonds/FD/RD paid in, expected maturity value, XIRR`
export function runTool(db: LocalDb, name: string, args: any): unknown {
  const f = (TOOLS as any)[name]; if (!f) return { error: `Unknown tool ${name}` }
  try { return f(db, args ?? {}) } catch (e: any) { return { error: String(e?.message ?? e) } }
}

// ====================================================================== agent 1: Insights Q&A (tool-calling loop)
const SYSTEM_QA = `You are Kosh, a careful personal-finance assistant for one user in India. Amounts are Indian rupees (₹); the financial year runs April–March. Today is {TODAY}.
You never guess numbers. To get facts, reply with ONLY a JSON object {"tool": "<name>", "args": {...}}. When you have what you need, reply with ONLY {"answer": "<short answer in plain English, using ₹ and Indian digit grouping>"}.
${TOOL_SPEC}`
/** Pulls the first JSON object out of a model reply (models sometimes add text around it). */
export function firstJson(text: string): any | null {
  const s = text.replace(/```(json)?/g, ''); const i = s.indexOf('{'); if (i < 0) return null
  let depth = 0, inStr = false, esc = false
  for (let j = i; j < s.length; j++) {
    const c = s[j]
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) { try { return JSON.parse(s.slice(i, j + 1)) } catch { return null } }
  }
  return null
}
export type QaResult = { answer: string; tools: string[]; local: boolean }
export async function ask(db: LocalDb, question: string, provider: LocalLlmProvider | null = readyLlm()): Promise<QaResult> {
  if (!provider) return ruleAnswer(db, question)
  const msgs: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: question }]
  const used: string[] = []
  for (let step = 0; step < 5; step++) {
    const reply = await provider.generate(SYSTEM_QA.replace('{TODAY}', istDate(Date.now())), msgs, { json: true, maxTokens: 400 })
    const j = firstJson(reply)
    if (j?.answer) return { answer: String(j.answer), tools: used, local: false }
    if (j?.tool && typeof j.tool === 'string') {
      const out = runTool(db, j.tool, j.args); used.push(j.tool)
      msgs.push({ role: 'assistant', content: JSON.stringify({ tool: j.tool, args: j.args ?? {} }) }, { role: 'user', content: `Result of ${j.tool}: ${JSON.stringify(out).slice(0, 3500)}\nNow answer, or call another tool.` })
      continue
    }
    if (reply.trim() && !reply.trim().startsWith('{')) return { answer: reply.trim(), tools: used, local: false }
    break
  }
  const r = ruleAnswer(db, question); return { ...r, tools: [...used, ...r.tools] }
}

/** Deterministic answers (no model): recognises the common questions and answers from the same tools. */
export function ruleAnswer(db: LocalDb, q: string): QaResult {
  const s = q.toLowerCase(); const ym = thisMonth(); const prev = addMonths(ym, -1)
  const span = (m: string) => { const [a, b] = monthRange(m); return { startDate: istDate(a), endDate: istDate(b) } }
  const dueM = s.match(/(?:next|in|within)\s+(\d{1,3})\s*days?/)
  if (/\b(bill|due|emi|premium|pay(?:ment)?s? (?:coming|due))\b/.test(s)) {
    const r = TOOLS.getUpcomingBills(db, { daysAhead: dueM ? Number(dueM[1]) : 30 })
    return { answer: r.bills.length ? `Due between ${r.from} and ${r.to} (${fmt(r.total * 100, { paise: false })} in all):\n` + r.bills.map(b => `• ${b.date}: ${b.name} — ${fmt(b.amount * 100, { paise: false })}`).join('\n') : `Nothing due between ${r.from} and ${r.to}.`, tools: ['getUpcomingBills'], local: true }
  }
  if (/\b(balances?|how much (money )?(do i have|is in)|bank|cash in hand)\b/.test(s)) {
    const r = TOOLS.getAccountBalances(db)
    return { answer: r.accounts.map(a => `• ${a.name}: ${fmt(a.balance * 100)}${a.note ? ' owed' : ''}`).join('\n') || 'No accounts yet.', tools: ['getAccountBalances'], local: true }
  }
  if (/\b(lic|policy|policies|bond|fd|rd|deposit|portfolio|investment|xirr|return)\b/.test(s)) {
    const r = TOOLS.getPortfolioSummary(db)
    return { answer: r.holdings.length ? `Paid in so far: ${fmt(r.totalPaidIn * 100, { paise: false })}.\n` + r.holdings.map(h => `• ${h.name} (${h.kind}): paid ${fmt(h.paidIn * 100, { paise: false })}${h.xirrPercent != null ? `, XIRR ${h.xirrPercent}%` : ''}`).join('\n') : 'No policies or deposits recorded.', tools: ['getPortfolioSummary'], local: true }
  }
  const cats = [...categories(db).values()].filter(c => c.kind === 'EXPENSE' && !c.parentId)
  const ALIAS: Record<string, string> = { dining: 'food', 'eating out': 'food', restaurant: 'food', swiggy: 'food', zomato: 'food', grocery: 'groceries', petrol: 'fuel', rent: 'housing', medicine: 'health', doctor: 'health', movie: 'entertainment' }
  const catHit = cats.find(c => s.includes(c.name.toLowerCase().split(/[ &]/)[0])) ?? cats.find(c => Object.entries(ALIAS).some(([k, v]) => s.includes(k) && c.id === v))
  if (/\b(compare|vs|versus|last month|previous month|change)\b/.test(s) && catHit) {
    const a = TOOLS.getSpendingByCategory(db, span(ym)).byCategory.find(x => x.category === catHit.name)?.amount ?? 0
    const b = TOOLS.getSpendingByCategory(db, span(prev)).byCategory.find(x => x.category === catHit.name)?.amount ?? 0
    const d = a - b
    return { answer: `${catHit.name}: ${fmt(a * 100, { paise: false })} in ${monthLabel(ym)} so far vs ${fmt(b * 100, { paise: false })} in ${monthLabel(prev)} — ${d === 0 ? 'the same' : `${fmt(Math.abs(d) * 100, { paise: false })} ${d > 0 ? 'more' : 'less'}`}.`, tools: ['getSpendingByCategory'], local: true }
  }
  if (catHit || /\b(spend|spent|spending|expense)\b/.test(s)) {
    const range = /last month|previous month/.test(s) ? span(prev) : /this (financial )?year|\bfy\b/.test(s) ? { startDate: `${Number(ym.slice(0, 4)) - (Number(ym.slice(5)) < 4 ? 1 : 0)}-04-01`, endDate: istDate(Date.now()) } : span(ym)
    const r = TOOLS.getSpendingByCategory(db, range)
    if (catHit) { const v = r.byCategory.find(x => x.category === catHit.name)?.amount ?? 0; return { answer: `${catHit.name}: ${fmt(v * 100, { paise: false })} from ${r.startDate} to ${r.endDate}.`, tools: ['getSpendingByCategory'], local: true } }
    return { answer: `Spent ${fmt(r.totalSpent * 100, { paise: false })} from ${r.startDate} to ${r.endDate}. Biggest: ` + r.byCategory.slice(0, 5).map(x => `${x.category} ${fmt(x.amount * 100, { paise: false })}`).join(', ') + '.', tools: ['getSpendingByCategory'], local: true }
  }
  const sm = s.match(/(?:find|search|show|when did i pay|payments? to)\s+(?:for\s+)?["']?([a-z0-9 &.-]{3,30})/)
  if (sm) {
    const r = TOOLS.searchTransactions(db, { query: sm[1].trim(), limit: 10 })
    return { answer: r.results.length ? r.results.map(x => `• ${x.date} ${x.payee || x.category}: ${fmt(x.amount * 100)}`).join('\n') : `No transactions matching "${sm[1].trim()}".`, tools: ['searchTransactions'], local: true }
  }
  return { answer: 'Without a downloaded model I can answer questions like: "Compare my food spend this month vs last month", "What bills are due in the next 15 days?", "What are my balances?", "How much did I spend last month?", "Find Swiggy", "My LIC returns". Download a model under Settings → On-device AI for free-form questions.', tools: [], local: true }
}

// ====================================================================== agent 2: smart categoriser (low-confidence messages / statement lines)
const SYSTEM_CAT = `You read one Indian bank/payment message or statement line and return ONLY JSON: {"merchant": string, "category": string, "confidence": number}.
"category" must be one of the category ids given. "confidence" is 0-100. If it is not money actually moving, use category "none" and confidence 0.`
export type CatGuess = { merchant: string | null; categoryId: string; confidence: number }
/** Validated: unknown categories are refused and confidence is capped at 79, so the result always waits in Review. */
export function validateCat(db: LocalDb, j: any): CatGuess | null {
  if (!j || typeof j !== 'object') return null
  const ids = new Set(db.rows('categories').map(c => c.id))
  if (!ids.has(j.category)) return null
  const conf = Math.max(0, Math.min(79, Math.round(Number(j.confidence) || 0)))
  if (conf < 20) return null
  return { merchant: j.merchant ? String(j.merchant).slice(0, 40) : null, categoryId: j.category, confidence: conf }
}
export async function categorise(db: LocalDb, text: string, provider: LocalLlmProvider | null = readyLlm()): Promise<CatGuess | null> {
  if (!provider) return null
  const cats = db.rows('categories').filter(c => !c.hidden && c.kind !== 'TRANSFER').map(c => c.id).join(', ')
  const out = await provider.generate(SYSTEM_CAT, [{ role: 'user', content: `Category ids: ${cats}\nMessage: ${mask(text)}` }], { json: true, maxTokens: 120 })
  return validateCat(db, firstJson(out))
}

// ====================================================================== agent 3: subscription & anomaly auditor
export type Finding = { kind: 'price_hike' | 'duplicate' | 'spike'; title: string; detail: string; amountPaise: number }
/** Deterministic scan; the model (if any) only rewrites the findings as a short note. */
export function audit(db: LocalDb, now = Date.now()): Finding[] {
  const out: Finding[] = []; const list = txns(db).filter(t => counted(t) && t.type === 'EXPENSE')
  // 1. Same merchant charged the same amount twice within 2 days.
  const sorted = [...list].sort((a, b) => a.dateMillis - b.dateMillis)
  for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length && sorted[j].dateMillis - sorted[i].dateMillis <= 2 * 86_400_000; j++) {
    const a = sorted[i], b = sorted[j]
    if (a.merchantName && a.merchantName === b.merchantName && a.amountPaise === b.amountPaise && !(a.reference && a.reference === b.reference) && now - b.dateMillis < 120 * 86_400_000)
      out.push({ kind: 'duplicate', title: `Possible double charge: ${a.merchantName}`, detail: `${fmt(a.amountPaise)} on ${istDate(a.dateMillis)} and again on ${istDate(b.dateMillis)}`, amountPaise: a.amountPaise })
  }
  // 2. Recurring charges (same payee in 3+ of the last 6 months) whose latest amount went up by more than 5%.
  const byMerchant = new Map<string, Txn[]>()
  list.filter(t => t.merchantName && now - t.dateMillis < 200 * 86_400_000).forEach(t => { const k = t.merchantName!; if (!byMerchant.has(k)) byMerchant.set(k, []); byMerchant.get(k)!.push(t) })
  for (const [m, ts] of byMerchant) {
    const months = new Map<string, number>(); ts.forEach(t => months.set(istMonth(t.dateMillis), Math.max(months.get(istMonth(t.dateMillis)) ?? 0, t.amountPaise)))
    if (months.size < 3) continue
    const seq = [...months.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(x => x[1])
    const last = seq.at(-1)!, before = seq.slice(0, -1); const typical = before.sort((a, b) => a - b)[Math.floor(before.length / 2)]
    const spread = Math.max(...before) - Math.min(...before)
    if (spread <= typical * 0.05 && last > typical * 1.05) out.push({ kind: 'price_hike', title: `${m} costs more`, detail: `${fmt(typical, { paise: false })} → ${fmt(last, { paise: false })} a month (+${Math.round((last / typical - 1) * 100)}%)`, amountPaise: last - typical })
  }
  // 3. A category this month above 1.5× its 3-month average (and at least ₹1,000 more).
  const ym = istMonth(now); const cats = categories(db)
  const top = (m: string) => new Map(byTopCategory(db, m))
  const cur = top(ym); const past = [1, 2, 3].map(k => top(addMonths(ym, -k)))
  for (const [c, v] of cur) {
    const avg = past.reduce((s, p) => s + (p.get(c) ?? 0), 0) / 3
    if (avg > 0 && v > avg * 1.5 && v - avg >= 100_000) out.push({ kind: 'spike', title: `${cats.get(c)?.name ?? c} is up`, detail: `${fmt(v, { paise: false })} so far in ${monthLabel(ym)} vs about ${fmt(avg, { paise: false })} a month before`, amountPaise: v - avg })
  }
  return out.sort((a, b) => b.amountPaise - a.amountPaise)
}
export async function auditNote(findings: Finding[], provider: LocalLlmProvider | null = readyLlm()): Promise<string | null> {
  if (!provider || !findings.length) return null
  return (await provider.generate('You are Kosh. Summarise these findings about the user\'s spending in at most 4 short bullet points with one practical next step each. Use only the facts given.', [{ role: 'user', content: JSON.stringify(findings.map(f => ({ title: f.title, detail: f.detail }))) }], { maxTokens: 300 })).trim()
}

// ====================================================================== monthly summary and unread messages
export async function summary(db: LocalDb, ym: string, provider: LocalLlmProvider | null = readyLlm()): Promise<{ text: string; source: 'AI' | 'LOCAL' }> {
  const t = monthTotals(db, ym); const cats = categories(db); const prev = monthTotals(db, addMonths(ym, -1))
  const facts = `Income ${fmt(t.income)}, spending ${fmt(t.expense)} (previous month ${fmt(prev.expense)}), invested ${fmt(t.invested)}. Biggest: ` + byTopCategory(db, ym).slice(0, 5).map(([c, v]) => `${cats.get(c)?.name ?? c} ${fmt(v)}`).join(', ') + '.'
  if (!provider) return { text: facts, source: 'LOCAL' }
  const text = await provider.generate('You are Kosh. Write the user\'s money summary for the month in at most 6 short bullet points using only these facts, then one practical suggestion.', [{ role: 'user', content: `${monthLabel(ym)}: ${facts}` }], { maxTokens: 350 })
  return { text: text.trim() || facts, source: 'AI' }
}

/** Removes identifiers before text goes to the local model (it stays on this device, but the habit is kept). */
export function mask(text: string): string {
  let s = text
  s = s.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[email]')
  s = s.replace(/\b[\w.-]{2,}@[a-z]+\b/gi, '[upi-id]')
  s = s.replace(/(?<!\d)(\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, '[phone]')
  s = s.replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, '[ifsc]').replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[pan]')
  s = s.replace(/\b(otp|password|pin|cvv)\b[^\n]{0,40}/gi, '[secret removed]')
  s = s.replace(/(?<![\d.,])([Xx*•]*\d[\d\s-]{6,}\d)(?![\d.,])/g, m => '••' + m.replace(/\D/g, '').slice(-2))
  return s.slice(0, 1200)
}

export function unknownMessages(db: LocalDb) {
  return db.rows('raw_messages').filter(m => m.outcome === 'IGNORED' && !['OTP', 'PROMOTIONAL', 'COLLECT_REQUEST', 'FAILED'].includes(m.ignoreReason) && m.body && !m.transactionId && /(rs\.?|inr|₹)\s*[\d,]+/i.test(m.body))
    .sort((a, b) => b.receivedAt - a.receivedAt).slice(0, 20)
}

export type Suggestion = { rawUid: string; type: string; direction: string; amountPaise: number; merchant: string | null; categoryId: string | null; dateMillis: number; confidence: number }
/** Reads skipped messages with the categoriser; amount and direction come from the message text, never from the model. */
export async function readUnknown(db: LocalDb, provider: LocalLlmProvider | null = readyLlm()): Promise<Suggestion[]> {
  if (!provider) throw new Error('Download the on-device model first (Settings → On-device AI).')
  const out: Suggestion[] = []; const cats = categories(db)
  for (const m of unknownMessages(db)) {
    const amt = String(m.body).match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i); if (!amt) continue
    const paise = Math.round(Number(amt[1].replace(/,/g, '')) * 100); if (!(paise > 0)) continue
    const g = await categorise(db, m.body, provider); if (!g) continue
    const kind = cats.get(g.categoryId)?.kind ?? 'EXPENSE'
    const credit = /\b(credited|received|deposited|refund)\b/i.test(m.body) && !/\bdebited\b/i.test(m.body)
    const type = kind === 'INCOME' ? (/refund/i.test(m.body) ? 'REFUND' : 'INCOME') : kind === 'INVESTMENT' ? 'INVESTMENT' : credit ? 'INCOME' : 'EXPENSE'
    out.push({ rawUid: m.uid, type, direction: type === 'INCOME' || type === 'REFUND' ? 'CREDIT' : 'DEBIT', amountPaise: paise, merchant: g.merchant, categoryId: g.categoryId, dateMillis: m.receivedAt, confidence: g.confidence })
  }
  return out
}

// Kept for the phone-side parity tests: aggregates only, no account numbers.
export function context(db: LocalDb): string {
  const cats = categories(db); const lines: string[] = []
  for (let k = 5; k >= 0; k--) { const ym = addMonths(thisMonth(), -k); const t = monthTotals(db, ym); if (t.count) lines.push(`${ym} | ${t.income / 100} | ${t.expense / 100} | ` + byTopCategory(db, ym).slice(0, 5).map(([c, v]) => `${cats.get(c)?.name ?? c} ${v / 100}`).join(', ')) }
  return lines.join('\n')
}

// ================================================================== 2.1: Kosh Intelligence briefing (on-device)
/**
 * Checks the on-device model's wording of Kosh's own findings before it is shown (same rules as the phone's Narrative.validate):
 * every ₹ amount and percentage must already be in the facts, "fraud"-type words are refused, formatting is stripped.
 */
export function validateNarrative(out: string, facts: string): string | null {
  const text = out.replace(/^#+\s*/gm, '').split('**').join('').replace(/^\s*[*-]\s+/gm, '• ').trim()
  if (!text || text.length > 2000) return null
  if (/\b(fraud|scam|stolen|irresponsible|wasteful)\b/i.test(text)) return null
  const norm = (v: string) => { const s = v.replace(/,/g, ''); return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s }
  const nums = (re: RegExp, s: string) => new Set([...s.matchAll(re)].map(m => norm(m[1])))
  const AMT = /₹\s?([\d,]+(?:\.\d{1,2})?)/g, PCT = /(\d+(?:\.\d+)?)\s?%/g
  const known = new Set([...nums(AMT, facts), ...nums(PCT, facts), ...nums(/(\d[\d,]*)/g, facts)])
  for (const n of nums(AMT, text)) if (!known.has(n)) return null
  for (const n of nums(PCT, text)) if (!known.has(n)) return null
  return text
}
export function cachedBriefing(key: string): { text: string; at: number } | null {
  try { const v = localStorage.getItem('kosh.brief.' + key); return v ? JSON.parse(v) : null } catch { return null }
}
/**
 * The on-device model rewrites Kosh's locally calculated findings; nothing leaves the browser. Validated and cached by the
 * findings fingerprint (unchanged data → the model is not run again). Null when no model is running.
 */
export async function briefing(key: string, period: string, lines: string[], provider: LocalLlmProvider | null = readyLlm()): Promise<{ text: string; at: number } | null> {
  const c = cachedBriefing(key); if (c) return c
  if (!provider) return null
  const facts = lines.map(l => '- ' + mask(l)).join('\n')
  const out = await provider.generate('You are Kosh, a calm personal-finance assistant for one user in India. Amounts are Indian rupees.',
    [{ role: 'user', content: `These findings were calculated by Kosh from my own saved transactions for ${period}:\n${facts}\n\n` +
      'Rewrite them as a short briefing of at most 6 bullet points, most important first. Use only the figures given; do not invent numbers. ' +
      'No judgemental words, never say fraud; end with at most one practical next step.' }], { maxTokens: 400 })
  const text = validateNarrative(out, facts)
  if (!text) throw new Error("The on-device model's wording did not match Kosh's figures, so it was not shown.")
  const v = { text, at: Date.now() }
  try { localStorage.setItem('kosh.brief.' + key, JSON.stringify(v)) } catch { /* private mode: no cache */ }
  return v
}
