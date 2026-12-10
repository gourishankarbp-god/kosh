// Home widget order and visibility (1.5.0). Stored per device as text such as "liquidity,kpis,-health,budgets"
// ("-" = hidden): web localStorage "kosh.homeLayout", phone Settings.homeLayout. Mirrors engine/HomeLayout.kt.
// Never synced, so each device keeps its own arrangement.
export type LayoutItem = { id: string; visible: boolean }

/** Saved order first (unknown and repeated ids dropped), then any widget not mentioned yet, visible, in default order. */
export function parseLayout(saved: string | null | undefined, known: string[]): LayoutItem[] {
  const out: LayoutItem[] = []; const seen = new Set<string>()
  for (const raw of (saved ?? '').split(',')) {
    const s = raw.trim(); const hidden = s.startsWith('-'); const id = hidden ? s.slice(1) : s
    if (known.includes(id) && !seen.has(id)) { seen.add(id); out.push({ id, visible: !hidden }) }
  }
  for (const id of known) if (!seen.has(id)) { seen.add(id); out.push({ id, visible: true }) }
  return out
}
export const serializeLayout = (items: LayoutItem[]) => items.map(i => (i.visible ? '' : '-') + i.id).join(',')
/** Moves the widget at `index` by `delta` places (clamped to the list). */
export function moveLayout(items: LayoutItem[], index: number, delta: number): LayoutItem[] {
  if (index < 0 || index >= items.length) return items
  const to = Math.max(0, Math.min(items.length - 1, index + delta))
  const l = [...items]; const [x] = l.splice(index, 1); l.splice(to, 0, x); return l
}
export const toggleLayout = (items: LayoutItem[], id: string) => items.map(i => i.id === id ? { ...i, visible: !i.visible } : i)
