package com.prash.kosh.engine

import kotlin.math.abs
import kotlin.math.pow

/** XIRR and CAGR for LIC, bonds and deposits (same maths as web/src/v2.ts). */
object Returns {
    private const val DAY = 86_400_000.0

    /** [amountPaise] negative = money paid in, positive = money received. */
    data class Flow(val dateMillis: Long, val amountPaise: Long)

    fun xirr(cf: List<Flow>): Double? {
        if (cf.size < 2 || cf.none { it.amountPaise < 0 } || cf.none { it.amountPaise > 0 }) return null
        val t0 = cf.minOf { it.dateMillis }
        val yrs = cf.map { (it.dateMillis - t0) / (365 * DAY) }
        fun npv(r: Double) = cf.indices.sumOf { cf[it].amountPaise / (1 + r).pow(yrs[it]) }
        fun d(r: Double) = cf.indices.sumOf { -yrs[it] * cf[it].amountPaise / (1 + r).pow(yrs[it] + 1) }
        var r = 0.08
        repeat(100) {
            val v = npv(r); val dv = d(r)
            if (!v.isFinite() || !dv.isFinite() || dv == 0.0) return@repeat
            val next = r - v / dv
            if (next <= -0.9999 || !next.isFinite()) return@repeat
            if (abs(next - r) < 1e-9) return next
            r = next
        }
        var lo = -0.9999; var hi = 10.0
        if (npv(lo) * npv(hi) > 0) return null
        repeat(300) { val m = (lo + hi) / 2; if (npv(lo) * npv(m) <= 0) hi = m else lo = m }
        return (lo + hi) / 2
    }

    fun cagr(startPaise: Long, endPaise: Long, fromMillis: Long, toMillis: Long): Double? {
        val years = (toMillis - fromMillis) / (365 * DAY)
        if (startPaise <= 0 || endPaise <= 0 || years <= 0) return null
        return (endPaise.toDouble() / startPaise).pow(1 / years) - 1
    }
}
