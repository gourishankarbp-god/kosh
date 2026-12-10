package com.prash.kosh.engine

import com.prash.kosh.engine.Analytics.DateRange
import java.time.LocalDate

/**
 * Kosh Intelligence (2.0 release 3, 1.4.0): local specialist agents, a lightweight orchestrator and the report builder.
 * Mirrored line for line by web/src/agents.ts and checked by the parity fixture. Agents are deterministic, run on the
 * device and never change data. Each finding carries its evidence numbers; screens turn findings into words and
 * The on-device model (optional) only rephrases the findings it is given.
 */
object Agents {
    /** severity: 3 = act now, 2 = worth a look, 1 = for information. impact = rupee size in paise, used for ranking. */
    data class Finding(val agent: String, val kind: String, val severity: Int, val impact: Long, val ref: String?, val values: List<Long>)
    data class Goal(val name: String, val targetPaise: Long, val targetDate: LocalDate?, val contributions: List<Analytics.Contribution>)
    data class Input(
        val txns: List<Analytics.Txn>, val cats: List<Analytics.Category>, val range: DateRange, val today: LocalDate, val archives: List<Analytics.Archive>,
        val budgets: List<Analytics.Budget>, val cards: List<Analytics.Card>, val rules: List<Analytics.Rule>, val avgMonthlyIncome: Long, val goals: List<Goal>,
        val unknownMessages: Int, val daysSinceSync: Int?, val daysSinceBackup: Int?,
        val smallTicketPaise: Long = Analytics.DEFAULT_SMALL_TICKET_PAISE,
    )

    private const val MIN_UNUSUAL_PAISE = 100_000L
    private const val MIN_NEW_MERCHANT_PAISE = 500_000L
    const val ANOMALY_BASELINE_DAYS = 90

    fun run(i: Input): List<Finding> =
        (transactionAgent(i) + spendingAgent(i) + budgetAgent(i) + subscriptionAgent(i) + savingsAgent(i) + cardAgent(i) + anomalyAgent(i) + qualityAgent(i))
            .sortedWith(compareByDescending<Finding> { it.severity }.thenByDescending { it.impact }.thenBy { it.agent }.thenBy { it.kind }.thenBy { it.ref ?: "" })

    private fun cutOf(i: Input) = DateRange(i.range.start, if (i.today.isBefore(i.range.end)) i.today else i.range.end)
    private fun f(agent: String, kind: String, severity: Int, impact: Long, ref: String?, vararg values: Long) = Finding(agent, kind, severity, impact, ref, values.toList())

    fun transactionAgent(i: Input): List<Finding> {
        val waiting = i.txns.filter { it.status == "PENDING_VERIFICATION" || it.status == "NEEDS_REVIEW" || it.status == "SUSPECTED_DUPLICATE" }
        val out = ArrayList<Finding>()
        if (waiting.isNotEmpty()) { val amt = waiting.sumOf { it.amountPaise }; out += f("TRANSACTIONS", "REVIEW_WAITING", 2, amt, null, waiting.size.toLong(), amt) }
        if (i.unknownMessages > 0) out += f("TRANSACTIONS", "UNKNOWN_MESSAGES", 1, 0, null, i.unknownMessages.toLong())
        return out
    }

    fun spendingAgent(i: Input): List<Finding> {
        val out = ArrayList<Finding>()
        for (x in Analytics.findings(i.txns, i.cats, i.range, i.today, i.smallTicketPaise)) when (x) {
            is Analytics.Finding.CategoryUp -> out += f("SPENDING", "CATEGORY_UP", 2, x.cur - x.prev, x.categoryId, x.cur, x.prev, x.pct.toLong())
            is Analytics.Finding.SmallTicketUp -> out += f("SPENDING", "SMALL_TICKET_UP", 1, x.cur - x.prev, null, x.cur, x.prev, x.pct.toLong())
            else -> {}
        }
        val b = Analytics.behaviour(i.txns, i.cats, cutOf(i), i.today, i.smallTicketPaise)
        if (b.count >= 10 && b.merchantConcentration != null && b.merchantConcentration >= 60)
            out += f("SPENDING", "MERCHANT_CONCENTRATION", 1, b.topMerchants.sumOf { it.second }, b.topMerchants.firstOrNull()?.first, b.merchantConcentration.toLong())
        return out
    }

    fun budgetAgent(i: Input): List<Finding> {
        if (i.budgets.isEmpty()) return emptyList()
        val month = DateRange.month(java.time.YearMonth.from(i.today))
        val s = Analytics.budgetSummary(i.budgets, month, i.today)
        val out = ArrayList<Finding>()
        if (s.overrunLikely && s.projected != null) out += f("BUDGET", "OVERRUN_LIKELY", 3, s.projected - s.available, null, s.projected, s.available)
        val byCat = i.budgets.associateBy { it.categoryId }
        for (c in s.over) { val b = byCat.getValue(c); out += f("BUDGET", "OVER", 3, b.spentPaise - b.availablePaise, c, b.spentPaise, b.availablePaise) }
        for (c in s.approaching) { val b = byCat.getValue(c); out += f("BUDGET", "APPROACHING", 2, b.availablePaise - b.spentPaise, c, (Analytics.percent(b.spentPaise, b.availablePaise) ?: 0).toLong(), b.availablePaise - b.spentPaise) }
        if (s.safeDaily != null && s.remaining > 0) out += f("BUDGET", "SAFE_DAILY", 1, 0, null, s.safeDaily, s.daysLeft.toLong())
        return out
    }

    fun subscriptionAgent(i: Input): List<Finding> {
        val out = ArrayList<Finding>()
        val r = Analytics.recurringReport(i.rules, i.txns, i.avgMonthlyIncome)
        for (c in r.changes) out += f("SUBSCRIPTIONS", "AMOUNT_CHANGED", if (c.pct > 0) 2 else 1, kotlin.math.abs(c.last - c.expected), c.ruleId, c.expected, c.last, c.pct.toLong())
        val known = i.rules.flatMap { listOfNotNull(it.name.lowercase(), it.merchant?.lowercase()) }.toSet()
        for (c in Analytics.recurringCandidates(i.txns, i.today, known)) {
            out += if (c.possibleDuplicate) f("SUBSCRIPTIONS", "POSSIBLE_DUPLICATE", 2, c.typical, c.merchant, c.typical, c.months.toLong())
            else f("SUBSCRIPTIONS", "NEW_RECURRING", 1, c.typical, c.merchant, c.typical, c.months.toLong())
        }
        if (r.burden != null && r.burden >= 40) out += f("SUBSCRIPTIONS", "BURDEN_HIGH", 2, r.monthlyExpense, null, r.burden.toLong(), r.monthlyExpense)
        return out
    }

    fun savingsAgent(i: Input): List<Finding> {
        val out = ArrayList<Finding>()
        val s = Analytics.summary(i.txns, cutOf(i), i.archives)
        if (s.income > 0 && s.netSavings < 0) out += f("SAVINGS", "NEGATIVE_SAVINGS", 3, -s.netSavings, null, s.netSavings, s.income)
        for (x in Analytics.findings(i.txns, i.cats, i.range, i.today, i.smallTicketPaise)) if (x is Analytics.Finding.SavingsRate)
            out += f("SAVINGS", if (x.cur > x.prev) "RATE_UP" else "RATE_DOWN", if (x.cur > x.prev) 1 else 2, 0, null, x.cur.toLong(), x.prev.toLong())
        for (g in i.goals) {
            val r = Analytics.goalReport(g.targetPaise, g.contributions, g.targetDate, i.today)
            if (r.onTrack == false && r.requiredMonthly != null) out += f("SAVINGS", "GOAL_BEHIND", 2, r.remaining, g.name, r.requiredMonthly, r.monthlyPace, r.remaining)
        }
        return out
    }

    fun cardAgent(i: Input): List<Finding> {
        val out = ArrayList<Finding>()
        for (c in i.cards) {
            val r = Analytics.cardReport(c, i.txns, i.cats, i.range, i.today)
            if (r.dueSoon && r.totalDue != null) out += f("CARDS", "DUE_SOON", if (r.daysToDue != null && r.daysToDue <= 3) 3 else 2, r.totalDue, c.accountId, r.totalDue, (r.daysToDue ?: 0).toLong())
            if (r.utilisation != null && r.utilisation >= 30) out += f("CARDS", "HIGH_UTILISATION", if (r.utilisation >= 70) 3 else 2, r.outstanding, c.accountId, r.utilisation.toLong(), r.outstanding)
            if (r.fees + r.interest > 0) out += f("CARDS", "FEES", 2, r.fees + r.interest, c.accountId, r.fees, r.interest)
            if (r.limit == null) out += f("CARDS", "NO_LIMIT", 1, 0, c.accountId)
        }
        return out
    }

    fun anomalyAgent(i: Input): List<Finding> {
        val cut = cutOf(i); val out = ArrayList<Finding>()
        val exp = i.txns.filter { it.status == "POSTED" && it.type == "EXPENSE" && it.merchant != null }
        for (t in exp.filter { Analytics.inRange(it.dateMillis, cut) }.sortedWith(compareBy<Analytics.Txn> { it.dateMillis }.thenBy { it.id })) {
            val day = Analytics.istDay(t.dateMillis); val m = t.merchant!!.lowercase()
            fun before(days: Long) = exp.filter { it.merchant!!.lowercase() == m && it.id != t.id && it.dateMillis < t.dateMillis && !Analytics.istDay(it.dateMillis).isBefore(day.minusDays(days)) }
            val base = before(ANOMALY_BASELINE_DAYS.toLong()).map { it.amountPaise }.sorted()
            if (base.size >= 3) {
                val n = base.size; val median = if (n % 2 == 1) base[(n - 1) / 2] else Analytics.divRound(base[n / 2 - 1] + base[n / 2], 2)
                if (t.amountPaise >= MIN_UNUSUAL_PAISE && t.amountPaise >= 3 * median) out += f("ANOMALY", "UNUSUAL_AMOUNT", 2, t.amountPaise - median, t.id, t.amountPaise, median, ANOMALY_BASELINE_DAYS.toLong())
            } else if (before(180).isEmpty() && t.amountPaise >= MIN_NEW_MERCHANT_PAISE) {
                out += f("ANOMALY", "NEW_MERCHANT_LARGE", 1, t.amountPaise, t.id, t.amountPaise)
            }
        }
        return out
    }

    fun qualityAgent(i: Input): List<Finding> {
        val q = Analytics.dataQuality(i.txns); val out = ArrayList<Finding>()
        if (q.uncategorised > 0) out += f("QUALITY", "UNCATEGORISED", 1, 0, null, q.uncategorised.toLong())
        if (q.unmatchedRefunds > 0) out += f("QUALITY", "UNMATCHED_REFUNDS", 1, 0, null, q.unmatchedRefunds.toLong())
        if (i.daysSinceSync != null && i.daysSinceSync >= 3) out += f("QUALITY", "SYNC_STALE", 2, 0, null, i.daysSinceSync.toLong())
        if (i.daysSinceBackup == null) out += f("QUALITY", "NO_BACKUP", 1, 0, null)
        else if (i.daysSinceBackup >= 7) out += f("QUALITY", "BACKUP_STALE", 2, 0, null, i.daysSinceBackup.toLong())
        return out
    }

    // ------------------------------------------------------------------ Financial Report Agent
    enum class ReportKind(val label: String) { WEEK("This week"), LAST_WEEK("Last week"), MONTH("This month"), LAST_MONTH("Last month"), FY("This FY"), LAST_FY("Last FY") }

    /** Weeks run Monday–Sunday (IST); months are calendar months; financial years April–March. */
    fun reportRange(kind: ReportKind, today: LocalDate): DateRange {
        val monday = today.minusDays((today.dayOfWeek.value - 1).toLong())
        val first = today.withDayOfMonth(1)
        return when (kind) {
            ReportKind.WEEK -> DateRange(monday, monday.plusDays(6))
            ReportKind.LAST_WEEK -> DateRange(monday.minusDays(7), monday.minusDays(1))
            ReportKind.MONTH -> DateRange(first, first.plusMonths(1).minusDays(1))
            ReportKind.LAST_MONTH -> DateRange(first.minusMonths(1), first.minusDays(1))
            ReportKind.FY -> Analytics.fyRange(today)
            ReportKind.LAST_FY -> Analytics.fyRange(Analytics.fyRange(today).start.minusDays(1))
        }
    }

    data class CategoryChange(val categoryId: String, val amount: Long, val previous: Long, val change: Int?)
    data class Coverage(val archivedMonths: Int, val pendingCount: Int, val pendingAmount: Long, val uncategorised: Int)
    data class Report(
        val range: DateRange, val previous: DateRange, val complete: Boolean, val daysCovered: Int,
        val summary: Analytics.Summary, val previousSummary: Analytics.Summary, val incomeChange: Int?, val expenseChange: Int?, val savingsRateChange: Int?,
        val categories: List<CategoryChange>, val topMerchants: List<Pair<String, Long>>, val recurringMonthly: Long, val coverage: Coverage,
    )

    fun buildReport(txns: List<Analytics.Txn>, cats: List<Analytics.Category>, range: DateRange, today: LocalDate, archives: List<Analytics.Archive>, rules: List<Analytics.Rule>, avgMonthlyIncome: Long): Report {
        val complete = today.isAfter(range.end)
        val cut = if (complete) range else DateRange(range.start, if (today.isBefore(range.start)) range.start else today)
        val previous = Analytics.comparablePrevious(cut)
        val summary = Analytics.summary(txns, range, archives); val cutSummary = Analytics.summary(txns, cut, archives); val previousSummary = Analytics.summary(txns, previous, archives)
        val cur = Analytics.byTopCategory(txns, cats, range); val prevMap = Analytics.byTopCategory(txns, cats, previous).toMap()
        val curCut = Analytics.byTopCategory(txns, cats, cut).toMap()
        val categories = cur.take(8).map { (c, v) -> CategoryChange(c, v, prevMap[c] ?: 0, Analytics.changePercent(curCut[c] ?: 0, prevMap[c] ?: 0)) }
        val b = Analytics.behaviour(txns, cats, range, today)
        val pending = txns.filter { Analytics.inRange(it.dateMillis, range) && (it.status == "PENDING_VERIFICATION" || it.status == "NEEDS_REVIEW" || it.status == "SUSPECTED_DUPLICATE") }
        val q = Analytics.dataQuality(txns.filter { Analytics.inRange(it.dateMillis, range) })
        return Report(
            range, previous, complete, Analytics.elapsedDays(range, today), summary, previousSummary,
            Analytics.changePercent(cutSummary.income, previousSummary.income), Analytics.changePercent(cutSummary.netExpense, previousSummary.netExpense),
            if (cutSummary.savingsRate != null && previousSummary.savingsRate != null) cutSummary.savingsRate - previousSummary.savingsRate else null,
            categories, b.topMerchants, Analytics.recurringReport(rules, txns, avgMonthlyIncome).monthlyExpense,
            Coverage(summary.archivedMonths, pending.size, pending.sumOf { it.amountPaise }, q.uncategorised),
        )
    }

    /** Stable fingerprint of findings + period, used to cache the on-device wording (unchanged data → no new AI call). */
    fun findingsKey(range: DateRange, f: List<Finding>): String {
        val s = range.start.toString() + range.end + f.joinToString(";") { "${it.agent}|${it.kind}|${it.ref ?: ""}|${it.values.joinToString(",")}" }
        var h = 5381L
        for (ch in s) h = ((h * 33) xor ch.code.toLong()) and 0xFFFFFFFFL
        return "${range.start}_${range.end}_" + java.lang.Long.toHexString(h)
    }
}
