package com.prash.kosh.engine

/**
 * Home widget order and visibility (1.5.0). Stored per device as text such as "liquidity,kpis,-health,budgets"
 * ("-" = hidden): phone Settings.homeLayout, web localStorage "kosh.homeLayout". Mirrored by web/src/homeLayout.ts.
 * Never synced, so each device keeps its own arrangement.
 */
object HomeLayout {
    data class Item(val id: String, val visible: Boolean)

    /** Saved order first (unknown and repeated ids dropped), then any widget not mentioned yet, visible, in default order. */
    fun parse(saved: String?, known: List<String>): List<Item> {
        val out = ArrayList<Item>(); val seen = HashSet<String>()
        for (raw in saved.orEmpty().split(',')) {
            val s = raw.trim(); val hidden = s.startsWith("-"); val id = s.removePrefix("-")
            if (id in known && seen.add(id)) out += Item(id, !hidden)
        }
        for (id in known) if (seen.add(id)) out += Item(id, true)
        return out
    }
    fun serialize(items: List<Item>): String = items.joinToString(",") { (if (it.visible) "" else "-") + it.id }
    /** Moves the widget at [index] by [delta] places (clamped to the list). */
    fun move(items: List<Item>, index: Int, delta: Int): List<Item> {
        if (index !in items.indices) return items
        val to = (index + delta).coerceIn(0, items.lastIndex)
        return items.toMutableList().apply { add(to, removeAt(index)) }
    }
    fun toggle(items: List<Item>, id: String): List<Item> = items.map { if (it.id == id) it.copy(visible = !it.visible) else it }
}
