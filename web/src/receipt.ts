// Reads merchant, date and total from the text of a photographed shop receipt (OCR output).
// Same rules as the phone (engine/ReceiptParser.kt) — change both together. The result only pre-fills a form.
export type Receipt = { merchant: string | null; date: string | null; totalPaise: number | null }

const AMOUNT = /(?<![\d.])(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?(?!\d)/g
const TOTAL_LABELS = [
  /grand\s*total/i,
  /(net\s*(amount|payable|total)|amount\s*(payable|due|paid)|total\s*(amount|payable|due)|bill\s*amount|to\s*pay)/i,
  /\btotal\b/i,
]
const NOT_TOTAL = /sub\s*-?\s*total|total\s*(qty|quantity|items?|savings?|discount|tax|gst)|items?\s*total|tax\s*total/i
const SKIP_MERCHANT = /tax\s*invoice|invoice|receipt|cash\s*memo|bill\s*(no|of)|gstin|gst\s*no|welcome|thank|phone|ph[:.]|tel[:.]|mob|www\.|@|fssai|date|time|cashier|table|order|^\W*$/i

export function parseReceipt(text: string): Receipt {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  return { merchant: merchant(lines), date: receiptDate(text), totalPaise: total(lines) }
}

function amountsIn(line: string): number[] {
  return [...line.matchAll(AMOUNT)].map(m => Number(m[1].replace(/,/g, '')) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0')).filter(v => v > 0)
}

function total(lines: string[]): number | null {
  for (const label of TOTAL_LABELS) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]; const m = l.match(label)
      if (!m || NOT_TOTAL.test(l)) continue
      const here = amountsIn(l.slice((m.index ?? 0) + m[0].length))
      const v = here.at(-1) ?? (lines[i + 1] !== undefined ? amountsIn(lines[i + 1]).at(-1) : undefined)
      if (v !== undefined) return v
    }
  }
  const withPaise = lines.flatMap(l => [...l.matchAll(AMOUNT)].filter(m => (m[2] ?? '').length === 2).map(m => amountsIn(m[0])[0] ?? 0)).filter(v => v > 0)
  return withPaise.length ? Math.max(...withPaise) : null
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
function make(y: number, m: number, d: number): string | null {
  const yy = y < 100 ? 2000 + y : y
  if (yy < 2000 || yy > 2100 || m < 1 || m > 12 || d < 1) return null
  const dt = new Date(Date.UTC(yy, m - 1, d))
  if (dt.getUTCMonth() !== m - 1) return null
  return `${yy}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
export function receiptDate(text: string): string | null {
  const a = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/)
  if (a) { const r = make(+a[1], +a[2], +a[3]); if (r) return r }
  for (const m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g)) { const r = make(+m[3], +m[2], +m[1]); if (r) return r }
  for (const m of text.matchAll(/\b(\d{1,2})[\s-]*([A-Za-z]{3})[a-z]*[\s,'-]*(\d{2,4})\b/g)) {
    const mo = MONTHS[m[2].toLowerCase()]; if (!mo) continue
    const r = make(+m[3], mo, +m[1]); if (r) return r
  }
  return null
}

function merchant(lines: string[]): string | null {
  const l = lines.slice(0, 6).find(l => (l.match(/[A-Za-z]/g)?.length ?? 0) >= 3 && (l.match(/\d/g)?.length ?? 0) <= Math.floor(l.length / 3) && !SKIP_MERCHANT.test(l))
  if (!l) return null
  const s = l.replace(/\s+/g, ' ').replace(/^[\s*\-=.,]+|[\s*\-=.,]+$/g, '')
  const t = s === s.toUpperCase() ? s.toLowerCase().split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : s
  return t.slice(0, 60)
}

/** Reads a receipt photo in the browser (Tesseract, on this computer) and pulls out merchant, date and total. */
export async function readReceipt(file: File): Promise<Receipt & { text: string }> {
  const { createWorker } = await import('tesseract.js')
  const w = await createWorker('eng')
  try { const { data } = await w.recognize(file); return { text: data.text, ...parseReceipt(data.text) } } finally { await w.terminate() }
}
