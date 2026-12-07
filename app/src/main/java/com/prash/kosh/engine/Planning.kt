package com.prash.kosh.engine

import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit

/**
 * Pure planning maths (no Android): bills calendar, cashflow runway, and shared-expense balances.
 * The web app has the same functions in web/src/planning.ts — change both together.
 */
object Planning {

    // ------------------------------------------------------------ calendar

    /** A repeating money movement: a recurring bill/income, an EMI, or a policy premium. */
    data class Flow(val key: String, val name: String, val amountPaise: Long, val income: Boolean, val start: LocalDate, val frequency: Frequency, val nextDue: LocalDate)

    /** Every due date of [f] from its next due date onwards that falls in [from]..[to]. Overdue next dates are kept. */
    fun occurrences(f: Flow, from: LocalDate, to: LocalDate): List<LocalDate> {
        val out = ArrayList<LocalDate>()
        var d: LocalDate? = f.nextDue
        while (d != null && !d.isAfter(to) && out.size < 400) {
            if (!d.isBefore(from)) out += d
            d = if (f.frequency == Frequency.ONE_TIME) null else Metrics.following(f.start, f.frequency, d)
        }
        return out
    }

    /** Day of month -> what is due that day in [month]. */
    fun calendar(flows: List<Flow>, month: YearMonth): Map<Int, List<Flow>> =
        flows.flatMap { f -> occurrences(f, month.atDay(1), month.atEndOfMonth()).map { it.dayOfMonth to f } }
            .groupBy({ it.first }, { it.second }).toSortedMap()

    // ------------------------------------------------------------ cashflow runway

    data class Forecast(
        val startPaise: Long,
        val dailySpendPaise: Long,
        /** Projected balance at the end of each day, index 0 = today. */
        val daily: List<Long>,
        val lowestPaise: Long,
        val lowestOn: LocalDate,
        /** First day the money is projected to go below zero, or null if it never does within the horizon. */
        val runsOutOn: LocalDate?,
    ) {
        fun at(days: Int): Long = daily[days.coerceIn(0, daily.size - 1)]
    }

    /**
     * Projects spendable money (bank + wallet + cash − card dues) for [days] days: recurring incomes and bills land on
     * their due dates, and everyday spending is taken off at the recent average daily rate. A local estimate only.
     */
    fun forecast(startPaise: Long, today: LocalDate, flows: List<Flow>, dailySpendPaise: Long, days: Int = 365): Forecast {
        val end = today.plusDays(days.toLong())
        val byDay = HashMap<LocalDate, Long>()
        // Anything overdue is assumed to be paid today.
        flows.forEach { f -> occurrences(f, minOf(f.nextDue, today), end).forEach { d -> byDay.merge(maxOf(d, today), if (f.income) f.amountPaise else -f.amountPaise, Long::plus) } }
        var bal = startPaise
        var lowest = startPaise; var lowestOn = today; var runsOut: LocalDate? = if (startPaise < 0) today else null
        val daily = ArrayList<Long>(days + 1)
        for (i in 0..days) {
            val d = today.plusDays(i.toLong())
            bal += (byDay[d] ?: 0) - (if (i == 0) 0 else dailySpendPaise)
            daily += bal
            if (bal < lowest) { lowest = bal; lowestOn = d }
            if (bal < 0 && runsOut == null) runsOut = d
        }
        return Forecast(startPaise, dailySpendPaise, daily, lowest, lowestOn, runsOut)
    }

    /** Average daily everyday spending over the last [days] days (spending not tied to a recurring payment). */
    fun averageDaily(totalPaise: Long, days: Int): Long = if (days <= 0) 0 else Math.round(totalPaise.toDouble() / days)

    // ------------------------------------------------------------ shared expenses

    /** null = me. */
    data class Share(val personId: Long?, val paise: Long)
    data class Bill(val paidBy: Long?, val totalPaise: Long, val shares: List<Share>)
    data class Settlement(val from: Long?, val to: Long?, val paise: Long)
    data class Transfer(val from: Long?, val to: Long?, val paise: Long)

    /** Splits [total] into [n] equal parts; leftover paise go to the first parts so the sum is exact. */
    fun splitEqual(total: Long, n: Int): List<Long> {
        require(n > 0)
        val base = total / n; val extra = (total % n).toInt()
        return List(n) { base + if (it < extra) 1 else 0 }
    }

    /** Splits by weights (percentages or share counts), largest-remainder rounding so the parts add up exactly. */
    fun splitWeighted(total: Long, weights: List<Double>): List<Long> {
        val sum = weights.sum(); require(sum > 0 && weights.all { it >= 0 })
        val raw = weights.map { total * it / sum }
        val parts = raw.map { kotlin.math.floor(it).toLong() }.toMutableList()
        var left = total - parts.sum()
        raw.indices.sortedByDescending { raw[it] - kotlin.math.floor(raw[it]) }.forEach { if (left > 0) { parts[it]++; left-- } }
        return parts
    }

    /**
     * Net position of everyone (null = me): positive = is owed money, negative = owes money. Sums to zero.
     * A bill credits its payer with the total and debits each share; a settlement credits the one who paid it.
     */
    fun balances(bills: List<Bill>, settlements: List<Settlement>): Map<Long?, Long> {
        val net = HashMap<Long?, Long>()
        bills.forEach { b -> net.merge(b.paidBy, b.totalPaise, Long::plus); b.shares.forEach { s -> net.merge(s.personId, -s.paise, Long::plus) } }
        settlements.forEach { s -> net.merge(s.from, s.paise, Long::plus); net.merge(s.to, -s.paise, Long::plus) }
        return net.filterValues { it != 0L }
    }

    /** The fewest payments that settle everyone up: the biggest debtor pays the biggest creditor, repeatedly. */
    fun simplify(net: Map<Long?, Long>): List<Transfer> {
        val cred = net.filterValues { it > 0 }.map { it.key to it.value }.toMutableList()
        val debt = net.filterValues { it < 0 }.map { it.key to -it.value }.toMutableList()
        val out = ArrayList<Transfer>()
        while (cred.isNotEmpty() && debt.isNotEmpty()) {
            cred.sortByDescending { it.second }; debt.sortByDescending { it.second }
            val (c, ca) = cred[0]; val (d, da) = debt[0]
            val x = minOf(ca, da)
            out += Transfer(d, c, x)
            if (ca == x) cred.removeAt(0) else cred[0] = c to ca - x
            if (da == x) debt.removeAt(0) else debt[0] = d to da - x
        }
        return out
    }

    fun daysBetween(a: LocalDate, b: LocalDate) = ChronoUnit.DAYS.between(a, b)
}
