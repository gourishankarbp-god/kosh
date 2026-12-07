package com.prash.kosh.engine

/** Shared bills: equal split, net balances and the fewest settle-up payments (same rules as web/src/v2.ts). */
object Shared {
    const val ME = "You"

    data class Entry(val paidBy: String, val amountPaise: Long, val shares: Map<String, Long>, val isSettlement: Boolean = false, val settleTo: String? = null)
    data class Payment(val from: String, val to: String, val amountPaise: Long)

    fun members(raw: String) = raw.split('|').map { it.trim() }.filter { it.isNotEmpty() }

    fun equalShares(members: List<String>, amountPaise: Long): Map<String, Long> {
        val base = amountPaise / members.size; var rest = amountPaise - base * members.size
        return members.associateWith { base + if (rest-- > 0) 1 else 0 }
    }

    fun balances(entries: List<Entry>, members: List<String>): Map<String, Long> {
        val net = members.associateWith { 0L }.toMutableMap()
        fun add(m: String, v: Long) { net[m] = (net[m] ?: 0) + v }
        for (e in entries) {
            if (e.isSettlement) { add(e.paidBy, e.amountPaise); e.settleTo?.let { add(it, -e.amountPaise) }; continue }
            add(e.paidBy, e.amountPaise)
            e.shares.forEach { (m, p) -> add(m, -p) }
        }
        return net
    }

    fun settlePlan(net: Map<String, Long>): List<Payment> {
        class Left(val m: String, var v: Long)
        val debt = net.filter { it.value < 0 }.map { Left(it.key, -it.value) }.sortedByDescending { it.v }
        val cred = net.filter { it.value > 0 }.map { Left(it.key, it.value) }.sortedByDescending { it.v }
        val out = mutableListOf<Payment>()
        var i = 0; var j = 0
        while (i < debt.size && j < cred.size) {
            val x = minOf(debt[i].v, cred[j].v)
            if (x > 0) out += Payment(debt[i].m, cred[j].m, x)
            debt[i].v -= x; cred[j].v -= x
            if (debt[i].v == 0L) i++
            if (cred[j].v == 0L) j++
        }
        return out
    }

    fun parseShares(json: String): Map<String, Long> =
        kotlinx.serialization.json.Json.parseToJsonElement(json.ifBlank { "{}" }).let { el ->
            (el as kotlinx.serialization.json.JsonObject).mapValues { (it.value as kotlinx.serialization.json.JsonPrimitive).content.toLong() }
        }

    fun sharesJson(shares: Map<String, Long>): String =
        kotlinx.serialization.json.JsonObject(shares.mapValues { kotlinx.serialization.json.JsonPrimitive(it.value) }).toString()
}
