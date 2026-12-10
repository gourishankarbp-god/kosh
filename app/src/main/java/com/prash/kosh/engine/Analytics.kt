package com.prash.kosh.engine

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * Kosh 2.0 analytics: deterministic financial metrics.
 *
 * Mirrored line for line by web/src/analytics.ts. Both are checked against the same fixture
 * (parity/dataset.json → parity/expected.json), so a change here must be made there too.
 * Rules (spec §8.1): only POSTED counts; transfers are never income or spending; money is integer
 * paise; dates are Asia/Kolkata calendar days.
 */
object Analytics {
    val IST: ZoneId = ZoneId.of("Asia/Kolkata")

    data class Split(val categoryId: String, val amountPaise: Long)
    data class Txn(
        val id: String, val type: String, val status: String, val direction: String, val amountPaise: Long, val dateMillis: Long,
        val categoryId: String?, val merchant: String?, val accountId: String?, val toAccountId: String?, val splits: List<Split> = emptyList(),
        // 1.3.0: used by recurring, forecast and data-quality metrics; null = unknown.
        val recurringId: String? = null, val sources: String? = null, val confidence: Int? = null, val linkedTxnId: String? = null,
    )
    data class Category(val id: String, val parentId: String?, val isFixed: Boolean)
    data class Account(val id: String, val kind: String, val bank: String?, val archived: Boolean, val balancePaise: Long)
    data class Budget(val categoryId: String, val availablePaise: Long, val spentPaise: Long)
    data class Archive(val month: String, val income: Long, val expense: Long, val refunds: Long, val invested: Long)
    /** Inclusive range of IST calendar dates. */
    data class DateRange(val start: LocalDate, val end: LocalDate) {
        companion object { fun month(m: YearMonth) = DateRange(m.atDay(1), m.atEndOfMonth()) }
    }

    // ------------------------------------------------------------------ integer helpers (round half away from zero)
    /** a ÷ b rounded half away from zero, exactly. */
    fun divRound(a: Long, b: Long): Long {
        require(b != 0L) { "divide by zero" }
        val neg = (a < 0) != (b < 0)
        val q = (2 * kotlin.math.abs(a) + kotlin.math.abs(b)) / (2 * kotlin.math.abs(b))
        return if (neg) -q else q
    }
    /** Whole percent of part in whole; null when whole is zero or less. */
    fun percent(part: Long, whole: Long): Int? = if (whole <= 0) null else divRound(part * 100, whole).toInt()
    /** Change from prev to cur in whole percent; null when prev is zero (no comparison possible). */
    fun changePercent(cur: Long, prev: Long): Int? = if (prev <= 0) null else divRound((cur - prev) * 100, prev).toInt()

    // ------------------------------------------------------------------ dates (IST)
    fun istDay(ms: Long): LocalDate = Instant.ofEpochMilli(ms).atZone(IST).toLocalDate()
    fun istHour(ms: Long): Int = Instant.ofEpochMilli(ms).atZone(IST).hour
    fun inRange(ms: Long, r: DateRange): Boolean { val d = istDay(ms); return !d.isBefore(r.start) && !d.isAfter(r.end) }
    fun daysBetweenInclusive(a: LocalDate, b: LocalDate): Int = ChronoUnit.DAYS.between(a, b).toInt() + 1

    /** Days of the range that have happened by [today] (inclusive); 0 before it starts. */
    fun elapsedDays(r: DateRange, today: LocalDate): Int =
        if (today.isBefore(r.start)) 0 else daysBetweenInclusive(r.start, if (today.isBefore(r.end)) today else r.end)
    /** Days left in the range counting today; 0 once it has ended. */
    fun remainingDays(r: DateRange, today: LocalDate): Int =
        if (today.isAfter(r.end)) 0 else daysBetweenInclusive(if (today.isBefore(r.start)) r.start else today, r.end)

    /**
     * The period to compare with. A range starting on the 1st compares with the same days of the previous month(s)
     * (1–20 Nov ↔ 1–20 Oct, Sep–Nov ↔ Jun–Aug); any other range compares with the same number of days just before it.
     */
    fun comparablePrevious(r: DateRange): DateRange {
        if (r.start.dayOfMonth == 1) {
            val months = (r.end.year - r.start.year) * 12 + (r.end.monthValue - r.start.monthValue)
            val startMonth = YearMonth.from(r.start).minusMonths(months + 1L)
            val endMonth = startMonth.plusMonths(months.toLong())
            val fullEnd = r.end.dayOfMonth == r.end.lengthOfMonth()
            val day = if (fullEnd) endMonth.lengthOfMonth() else minOf(r.end.dayOfMonth, endMonth.lengthOfMonth())
            return DateRange(startMonth.atDay(1), endMonth.atDay(day))
        }
        val len = daysBetweenInclusive(r.start, r.end).toLong()
        return DateRange(r.start.minusDays(len), r.start.minusDays(1))
    }

    /** Indian financial year (April–March) containing [day]. */
    fun fyRange(day: LocalDate): DateRange {
        val s = if (day.monthValue >= 4) day.year else day.year - 1
        return DateRange(LocalDate.of(s, 4, 1), LocalDate.of(s + 1, 3, 31))
    }

    // ------------------------------------------------------------------ accounts
    // Loans and debit cards are WALLET accounts tagged in `bank` by the web app. They hold no spendable money.
    fun isLoanAccount(kind: String, bank: String?): Boolean = kind == "WALLET" && (bank == "Lent" || bank == "Borrowed")
    fun isDebitCard(kind: String, bank: String?): Boolean = kind == "WALLET" && bank != null && bank.startsWith("debit:")

    data class Liquidity(val bank: Long, val cash: Long, val wallet: Long, val available: Long, val cardOutstanding: Long)
    /** Available liquidity = bank + cash + wallets. Card balances are shown separately and never added; credit limits are not money. */
    fun liquidity(accounts: List<Account>): Liquidity {
        var bank = 0L; var cash = 0L; var wallet = 0L; var card = 0L
        for (a in accounts) {
            if (a.archived || isLoanAccount(a.kind, a.bank) || isDebitCard(a.kind, a.bank)) continue
            when (a.kind) {
                "BANK" -> bank += a.balancePaise
                "CASH" -> cash += a.balancePaise
                "WALLET" -> wallet += a.balancePaise
                "CARD" -> card += -a.balancePaise
            }
        }
        return Liquidity(bank, cash, wallet, bank + cash + wallet, card)
    }

    // ------------------------------------------------------------------ period summary (§3.1)
    data class Summary(
        val income: Long, val grossExpense: Long, val refunds: Long, val netExpense: Long, val invested: Long, val transfers: Long,
        val netSavings: Long, val savingsRate: Int?, val count: Int, val archivedMonths: Int,
    )
    /**
     * Totals for a period. Net expense = gross expense − refunds (never below zero). Net savings = income − net expense;
     * investments and premiums are reported separately. Months in the Drive archive contribute their stored totals.
     */
    fun summary(txns: List<Txn>, r: DateRange, archives: List<Archive> = emptyList()): Summary {
        var income = 0L; var gross = 0L; var refunds = 0L; var invested = 0L; var transfers = 0L; var count = 0
        for (t in txns) {
            if (t.status != "POSTED" || !inRange(t.dateMillis, r)) continue
            count++
            when (t.type) {
                "INCOME" -> income += t.amountPaise
                "EXPENSE" -> gross += t.amountPaise
                "REFUND" -> refunds += t.amountPaise
                "INVESTMENT" -> invested += t.amountPaise
                "TRANSFER" -> transfers += t.amountPaise
            }
        }
        var archivedMonths = 0
        for (a in archives) {
            val first = YearMonth.parse(a.month).atDay(1)
            if (first.isBefore(r.start) || first.isAfter(r.end)) continue
            archivedMonths++; income += a.income; gross += a.expense; refunds += a.refunds; invested += a.invested
        }
        val net = maxOf(0L, gross - refunds)
        val rate = if (income <= 0) null else divRound((income - net) * 100, income).toInt()
        return Summary(income, gross, refunds, net, invested, transfers, income - net, rate, count, archivedMonths)
    }

    // ------------------------------------------------------------------ expense lines and categories
    data class Line(val categoryId: String, val amountPaise: Long, val t: Txn)
    /** POSTED expense lines in the range: split transactions contribute their parts. */
    fun expenseLines(txns: List<Txn>, r: DateRange): List<Line> {
        val out = ArrayList<Line>()
        for (t in txns) {
            if (t.status != "POSTED" || t.type != "EXPENSE" || !inRange(t.dateMillis, r)) continue
            if (t.splits.isNotEmpty()) t.splits.forEach { out += Line(it.categoryId, it.amountPaise, t) }
            else out += Line(t.categoryId ?: "other", t.amountPaise, t)
        }
        return out
    }
    fun topCategoryOf(id: String, cats: Map<String, Category>): String = cats[id]?.parentId ?: id.substringBefore('.')
    private fun isFixedCategory(id: String, cats: Map<String, Category>): Boolean {
        val c = cats[id] ?: return false
        return c.isFixed || (c.parentId != null && cats[c.parentId]?.isFixed == true)
    }
    /** Spending by top-level category, largest first (ties by id). Gross, before refunds. */
    fun byTopCategory(txns: List<Txn>, cats: List<Category>, r: DateRange): List<Pair<String, Long>> {
        val byId = cats.associateBy { it.id }; val m = LinkedHashMap<String, Long>()
        for (l in expenseLines(txns, r)) { val k = topCategoryOf(l.categoryId, byId); m[k] = (m[k] ?: 0) + l.amountPaise }
        return sortDesc(m.entries.map { it.key to it.value })
    }
    private fun sortDesc(e: List<Pair<String, Long>>) = e.sortedWith(compareByDescending<Pair<String, Long>> { it.second }.thenBy { it.first })

    // ------------------------------------------------------------------ spending behaviour (§3.2)
    data class Bucket(val total: Long = 0, val count: Int = 0) { operator fun plus(p: Long) = Bucket(total + p, count + 1) }
    data class Bands(val morning: Long, val afternoon: Long, val evening: Long, val night: Long)
    data class Largest(val amountPaise: Long, val merchant: String?, val id: String)
    data class Behaviour(
        val days: Int, val dailyAverage: Long, val weeklyAverage: Long,
        val weekday: Bucket, val weekend: Bucket, val night: Bucket, val bands: Bands,
        val smallTicket: Bucket, val count: Int, val averageValue: Long?, val medianValue: Long?, val largest: Largest?,
        val topMerchants: List<Pair<String, Long>>, val merchantConcentration: Int?,
        val topCategories: List<Pair<String, Long>>, val categoryConcentration: Int?,
        val refundRatio: Int?, val volatility: Int?, val fixed: Long, val variable: Long,
    )
    const val DEFAULT_SMALL_TICKET_PAISE = 20_000L // ₹200
    const val DEFAULT_NIGHT_START = 22
    const val DEFAULT_NIGHT_END = 5

    /**
     * Behaviour metrics over the days that have happened in [r]. See web/src/analytics.ts for the definitions;
     * time bands: morning 05–12, afternoon 12–17, evening 17–22, night 22–05 (IST).
     */
    fun behaviour(
        txns: List<Txn>, cats: List<Category>, r: DateRange, today: LocalDate,
        smallTicketPaise: Long = DEFAULT_SMALL_TICKET_PAISE, nightStartHour: Int = DEFAULT_NIGHT_START, nightEndHour: Int = DEFAULT_NIGHT_END,
    ): Behaviour {
        val byId = cats.associateBy { it.id }
        val s = summary(txns, r)
        val exp = txns.filter { it.status == "POSTED" && it.type == "EXPENSE" && inRange(it.dateMillis, r) }
            .sortedWith(compareBy<Txn> { it.dateMillis }.thenBy { it.id })
        val days = elapsedDays(r, today)
        var weekday = Bucket(); var weekend = Bucket(); var night = Bucket(); var small = Bucket()
        var morning = 0L; var afternoon = 0L; var evening = 0L; var nightBand = 0L
        val merchants = LinkedHashMap<String, Long>()
        val perDay = HashMap<LocalDate, Long>()
        var largest: Largest? = null
        for (t in exp) {
            val z = Instant.ofEpochMilli(t.dateMillis).atZone(IST)
            val h = z.hour
            if (z.dayOfWeek == DayOfWeek.SATURDAY || z.dayOfWeek == DayOfWeek.SUNDAY) weekend += t.amountPaise else weekday += t.amountPaise
            when (h) {
                in 5..11 -> morning += t.amountPaise
                in 12..16 -> afternoon += t.amountPaise
                in 17..21 -> evening += t.amountPaise
                else -> nightBand += t.amountPaise
            }
            val inNight = if (nightStartHour > nightEndHour) (h >= nightStartHour || h < nightEndHour) else (h >= nightStartHour && h < nightEndHour)
            if (inNight) night += t.amountPaise
            if (t.amountPaise < smallTicketPaise) small += t.amountPaise
            val mk = t.merchant ?: "Unknown"; merchants[mk] = (merchants[mk] ?: 0) + t.amountPaise
            val d = z.toLocalDate(); perDay[d] = (perDay[d] ?: 0) + t.amountPaise
            if (largest == null || t.amountPaise > largest.amountPaise) largest = Largest(t.amountPaise, t.merchant, t.id)
        }
        val values = exp.map { it.amountPaise }.sorted()
        val n = values.size
        val median = when { n == 0 -> null; n % 2 == 1 -> values[(n - 1) / 2]; else -> divRound(values[n / 2 - 1] + values[n / 2], 2) }
        val topM = sortDesc(merchants.entries.map { it.key to it.value }).take(3)
        val topC = byTopCategory(txns, cats, r).take(3)
        var fixed = 0L; var variable = 0L
        for (l in expenseLines(txns, r)) if (isFixedCategory(l.categoryId, byId)) fixed += l.amountPaise else variable += l.amountPaise
        var volatility: Int? = null
        if (days >= 2 && s.grossExpense > 0) {
            val series = DoubleArray(days) { i -> (perDay[r.start.plusDays(i.toLong())] ?: 0L).toDouble() }
            var sum = 0.0; for (v in series) sum += v
            val mean = sum / days
            var varSum = 0.0; for (v in series) varSum += (v - mean) * (v - mean)
            val variance = varSum / days
            volatility = if (mean > 0) jsRound(Math.sqrt(variance) / mean * 100) else null
        }
        return Behaviour(
            days, if (days > 0) divRound(s.netExpense, days.toLong()) else 0, if (days > 0) divRound(s.netExpense * 7, days.toLong()) else 0,
            weekday, weekend, night, Bands(morning, afternoon, evening, nightBand), small, n,
            if (n > 0) divRound(s.netExpense, n.toLong()) else null, median, largest,
            topM, percent(topM.sumOf { it.second }, s.grossExpense), topC, percent(topC.sumOf { it.second }, s.grossExpense),
            percent(s.refunds, s.grossExpense), volatility, fixed, variable,
        )
    }
    /** Same as JavaScript Math.round for the non-negative values used here (half up). */
    private fun jsRound(v: Double): Int = Math.floor(v + 0.5).toInt()

    /** Gross spending per elapsed day of the range (for trend bars), oldest first. */
    fun dailySpend(txns: List<Txn>, r: DateRange, today: LocalDate): List<Pair<LocalDate, Long>> {
        val days = elapsedDays(r, today); val m = HashMap<LocalDate, Long>()
        for (t in txns) if (t.status == "POSTED" && t.type == "EXPENSE" && inRange(t.dateMillis, r)) { val d = istDay(t.dateMillis); m[d] = (m[d] ?: 0) + t.amountPaise }
        return (0 until days).map { i -> val d = r.start.plusDays(i.toLong()); d to (m[d] ?: 0L) }
    }

    // ------------------------------------------------------------------ budgets (§3.3)
    data class BudgetSummary(
        val available: Long, val spent: Long, val remaining: Long, val utilisation: Int?,
        val daysLeft: Int, val safeDaily: Long?, val projected: Long?, val overrunLikely: Boolean,
        val approaching: List<String>, val over: List<String>, val adherence: Int?,
    )
    /**
     * Budget position for one budget month. Rows come from the existing budget logic (limits, rollover).
     *  - Safe daily spending = remaining ÷ days left counting today (rounded down); null once the month is over.
     *  - Projected month-end spend = spent so far at the current daily pace × days in the month (an estimate).
     *  - Approaching = 80–99% used; over = 100%+. Adherence = share of budgets within their limit.
     */
    fun budgetSummary(rows: List<Budget>, month: DateRange, today: LocalDate, approachingAt: Int = 80): BudgetSummary {
        val available = rows.sumOf { it.availablePaise }
        val spent = rows.sumOf { it.spentPaise }
        val remaining = available - spent
        val total = daysBetweenInclusive(month.start, month.end)
        val elapsed = elapsedDays(month, today)
        val daysLeft = remainingDays(month, today)
        val projected = when { elapsed == 0 -> null; elapsed >= total -> spent; else -> divRound(spent * total, elapsed.toLong()) }
        fun pct(b: Budget) = percent(b.spentPaise, b.availablePaise) ?: 0
        val sorted = rows.sortedBy { it.categoryId }
        return BudgetSummary(
            available, spent, remaining, percent(spent, available), daysLeft,
            if (daysLeft == 0) null else if (remaining <= 0) 0 else remaining / daysLeft,
            projected, projected != null && available > 0 && projected > available,
            sorted.filter { pct(it) in approachingAt..99 }.map { it.categoryId },
            sorted.filter { pct(it) >= 100 }.map { it.categoryId },
            if (rows.isEmpty()) null else divRound(rows.count { it.spentPaise <= it.availablePaise } * 100L, rows.size.toLong()).toInt(),
        )
    }

    // ------------------------------------------------------------------ local findings for the Home insight card
    sealed class Finding {
        data class CategoryUp(val categoryId: String, val cur: Long, val prev: Long, val pct: Int) : Finding()
        data class SavingsRate(val cur: Int, val prev: Int) : Finding()
        data class SmallTicketUp(val cur: Long, val prev: Long, val pct: Int) : Finding()
    }
    /**
     * Up to two evidence-backed findings comparing a period with its comparable previous period:
     * the category with the largest rise (≥ 20% and ≥ ₹500), a savings-rate change of 5+ points,
     * and small-ticket spending up 20%+ (≥ ₹300). Nothing is reported without data in both periods.
     */
    fun findings(
        txns: List<Txn>, cats: List<Category>, r: DateRange, today: LocalDate,
        smallTicketPaise: Long = DEFAULT_SMALL_TICKET_PAISE,
    ): List<Finding> {
        // Compare only the days that have happened: a current month is cut at today, and so is its comparison window.
        val cutR = DateRange(r.start, if (today.isBefore(r.end)) today else r.end)
        val cutPrev = comparablePrevious(cutR)
        val out = ArrayList<Finding>()
        val cur = byTopCategory(txns, cats, cutR).toMap(); val prev = byTopCategory(txns, cats, cutPrev).toMap()
        var best: Finding.CategoryUp? = null
        for ((k, v) in cur.entries.sortedBy { it.key }) {
            val p = prev[k] ?: 0; if (p <= 0) continue
            val pct = changePercent(v, p)!!
            if (pct >= 20 && v - p >= 50_000 && (best == null || v - p > best.cur - best.prev)) best = Finding.CategoryUp(k, v, p, pct)
        }
        best?.let { out += it }
        val sc = summary(txns, cutR); val sp = summary(txns, cutPrev)
        if (sc.savingsRate != null && sp.savingsRate != null && kotlin.math.abs(sc.savingsRate - sp.savingsRate) >= 5) out += Finding.SavingsRate(sc.savingsRate, sp.savingsRate)
        val bc = behaviour(txns, cats, cutR, today, smallTicketPaise).smallTicket.total
        val bp = behaviour(txns, cats, cutPrev, cutPrev.end, smallTicketPaise).smallTicket.total
        if (bp > 0) { val pct = changePercent(bc, bp)!!; if (pct >= 20 && bc - bp >= 30_000) out += Finding.SmallTicketUp(bc, bp, pct) }
        return out.take(2)
    }

    // ================================================================== Kosh 2.0 release 2 (1.3.0) — see web/src/analytics.ts for definitions
    fun freqMonths(f: String): Int = when (f) { "MONTHLY" -> 1; "QUARTERLY" -> 3; "HALF_YEARLY" -> 6; "YEARLY" -> 12; else -> 0 }
    /** d + n months, keeping the day where possible. */
    fun addMonthsKeep(d: LocalDate, n: Long): LocalDate = d.plusMonths(n) // java.time clamps to the month end like the web helper
    fun nextOccurrence(anchor: LocalDate, frequency: String, from: LocalDate): LocalDate? {
        val step = freqMonths(frequency).toLong()
        if (step == 0L) return if (!anchor.isBefore(from)) anchor else null
        var n = 0L; var d = anchor
        while (d.isBefore(from) && n < 2400) { n++; d = anchor.plusMonths(n * step) }
        return d
    }

    // ------------------------------------------------------------------ credit cards (§3.5)
    data class Card(val accountId: String, val balancePaise: Long, val limitPaise: Long?, val statementBalancePaise: Long?, val totalDuePaise: Long?, val minDuePaise: Long?, val dueDate: LocalDate?)
    data class CardReport(
        val accountId: String, val outstanding: Long, val limit: Long?, val available: Long?, val utilisation: Int?,
        val spend: Long, val payments: Long, val refunds: Long, val fees: Long, val interest: Long,
        val statementBalance: Long?, val totalDue: Long?, val minDue: Long?, val dueDate: LocalDate?, val daysToDue: Int?, val dueSoon: Boolean,
        val topCategories: List<Pair<String, Long>>,
    )
    const val FEE_CATEGORY = "charges.fees"
    const val INTEREST_CATEGORY = "charges.interest"
    fun cardReport(card: Card, txns: List<Txn>, cats: List<Category>, r: DateRange, today: LocalDate): CardReport {
        val byId = cats.associateBy { it.id }
        var spend = 0L; var payments = 0L; var refunds = 0L; var fees = 0L; var interest = 0L; val catTotals = LinkedHashMap<String, Long>()
        for (t in txns) {
            if (t.status != "POSTED" || !inRange(t.dateMillis, r)) continue
            if (t.type == "EXPENSE" && t.accountId == card.accountId) {
                spend += t.amountPaise
                val lines = if (t.splits.isNotEmpty()) t.splits else listOf(Split(t.categoryId ?: "other", t.amountPaise))
                for (l in lines) {
                    if (l.categoryId == FEE_CATEGORY) fees += l.amountPaise
                    if (l.categoryId == INTEREST_CATEGORY) interest += l.amountPaise
                    val k = topCategoryOf(l.categoryId, byId); catTotals[k] = (catTotals[k] ?: 0) + l.amountPaise
                }
            } else if (t.type == "TRANSFER" && t.toAccountId == card.accountId) payments += t.amountPaise
            else if (t.type == "REFUND" && t.accountId == card.accountId) refunds += t.amountPaise
        }
        val outstanding = -card.balancePaise
        val limit = card.limitPaise?.takeIf { it > 0 }
        val daysToDue = card.dueDate?.let { daysBetweenInclusive(today, it) - 1 }
        return CardReport(
            card.accountId, outstanding, limit, limit?.let { it - outstanding }, limit?.let { percent(maxOf(0L, outstanding), it) },
            spend, payments, refunds, fees, interest, card.statementBalancePaise, card.totalDuePaise, card.minDuePaise, card.dueDate,
            daysToDue, daysToDue != null && daysToDue in 0..7, sortDesc(catTotals.entries.map { it.key to it.value }).take(3),
        )
    }
    data class CardsUtilisation(val utilisation: Int?, val withLimit: Int, val withoutLimit: Int, val outstanding: Long, val limit: Long)
    fun cardsUtilisation(reports: List<CardReport>): CardsUtilisation {
        val known = reports.filter { it.limit != null }
        val out = known.sumOf { maxOf(0L, it.outstanding) }; val lim = known.sumOf { it.limit ?: 0L }
        return CardsUtilisation(percent(out, lim), known.size, reports.size - known.size, out, lim)
    }

    // ------------------------------------------------------------------ recurring & subscriptions (§3.6)
    data class Rule(val id: String, val name: String, val type: String, val amountPaise: Long, val frequency: String, val active: Boolean, val nextDueDate: LocalDate?, val startDate: LocalDate, val merchant: String?)
    data class AmountChange(val ruleId: String, val expected: Long, val last: Long, val pct: Int)
    data class RecurringReport(val activeCount: Int, val monthlyExpense: Long, val annualExpense: Long, val monthlyIncome: Long, val burden: Int?, val changes: List<AmountChange>)
    fun recurringReport(rules: List<Rule>, txns: List<Txn>, avgMonthlyIncome: Long): RecurringReport {
        var monthly = 0L; var monthlyInc = 0L; var annualExp = 0L; var count = 0
        val changes = ArrayList<AmountChange>()
        for (r in rules.sortedBy { it.id }) {
            val step = freqMonths(r.frequency).toLong(); if (!r.active || step == 0L) continue
            count++
            if (r.type == "INCOME") { monthlyInc += divRound(r.amountPaise, step); continue }
            if (r.type != "EXPENSE" && r.type != "INVESTMENT") continue
            monthly += divRound(r.amountPaise, step); annualExp += divRound(r.amountPaise * 12, step)
            val last = txns.filter { it.recurringId == r.id && it.status == "POSTED" }.maxByOrNull { it.dateMillis }
            if (last != null && r.amountPaise > 0) { val pct = changePercent(last.amountPaise, r.amountPaise)!!; if (kotlin.math.abs(pct) >= 1) changes += AmountChange(r.id, r.amountPaise, last.amountPaise, pct) }
        }
        return RecurringReport(count, monthly, annualExp, monthlyInc, percent(monthly, avgMonthlyIncome), changes)
    }
    data class Candidate(val merchant: String, val typical: Long, val months: Int, val lastDate: LocalDate, val possibleDuplicate: Boolean)
    fun recurringCandidates(txns: List<Txn>, today: LocalDate, known: Set<String>): List<Candidate> {
        val from = today.withDayOfMonth(1).minusMonths(5)
        val by = java.util.TreeMap<String, MutableList<Txn>>()
        for (t in txns) {
            if (t.status != "POSTED" || t.type != "EXPENSE" || t.merchant == null) continue
            val d = istDay(t.dateMillis); if (d.isBefore(from) || d.isAfter(today)) continue
            val k = t.merchant.lowercase(); if (k in known) continue
            by.getOrPut(k) { ArrayList() }.add(t)
        }
        val out = ArrayList<Candidate>()
        for ((_, list) in by) {
            val vals = list.map { it.amountPaise }.sorted(); val n = vals.size
            val median = if (n % 2 == 1) vals[(n - 1) / 2] else divRound(vals[n / 2 - 1] + vals[n / 2], 2)
            val near = list.filter { kotlin.math.abs(it.amountPaise - median) * 10 <= median }
            val months = near.map { YearMonth.from(istDay(it.dateMillis)) }.toSet()
            if (months.size < 3) continue
            val lastDate = near.maxOf { istDay(it.dateMillis) }
            val latest = months.max()
            val inLatest = near.count { YearMonth.from(istDay(it.dateMillis)) == latest }
            out += Candidate(list[0].merchant!!, median, months.size, lastDate, inLatest >= 2)
        }
        return out
    }

    // ------------------------------------------------------------------ cash flow (§3.4)
    data class MonthFlow(val month: String, val income: Long, val refunds: Long, val expense: Long, val invested: Long, val net: Long, val archived: Boolean)
    fun cashFlowByMonth(txns: List<Txn>, months: List<YearMonth>, archives: List<Archive> = emptyList()): List<MonthFlow> = months.map { m ->
        val a = archives.firstOrNull { it.month == m.toString() }
        if (a != null) MonthFlow(m.toString(), a.income, a.refunds, a.expense, a.invested, a.income + a.refunds - a.expense - a.invested, true)
        else { val s = summary(txns, DateRange.month(m)); MonthFlow(m.toString(), s.income, s.refunds, s.grossExpense, s.invested, s.income + s.refunds - s.grossExpense - s.invested, false) }
    }
    data class CashMoves(val withdrawn: Long, val deposited: Long, val spent: Long)
    fun cashMoves(txns: List<Txn>, cashAccountId: String?, r: DateRange): CashMoves {
        if (cashAccountId == null) return CashMoves(0, 0, 0)
        var w = 0L; var d = 0L; var s = 0L
        for (t in txns) {
            if (t.status != "POSTED" || !inRange(t.dateMillis, r)) continue
            if (t.type == "TRANSFER" && t.toAccountId == cashAccountId) w += t.amountPaise
            else if (t.type == "TRANSFER" && t.accountId == cashAccountId) d += t.amountPaise
            else if (t.type == "EXPENSE" && t.accountId == cashAccountId) s += t.amountPaise
        }
        return CashMoves(w, d, s)
    }
    data class Schedule(val label: String, val amountPaise: Long, val income: Boolean, val frequency: String, val anchor: LocalDate, val next: LocalDate?)
    data class ForecastEvent(val date: LocalDate, val label: String, val amountPaise: Long, val income: Boolean)
    data class Forecast(
        val start: Long, val days: Int, val knownOut: Long, val expectedIn: Long, val variable: Long, val dailyVariable: Long,
        val endWithoutIncome: Long, val endWithIncome: Long, val lowest: Long, val lowestDate: LocalDate, val events: List<ForecastEvent>, val series: List<Pair<LocalDate, Long>>,
    )
    fun forecast(start: Long, today: LocalDate, schedules: List<Schedule>, cardDues: List<ForecastEvent>, txns: List<Txn>, cats: List<Category>, days: Int = 30): Forecast {
        val end = today.plusDays(days - 1L)
        val events = ArrayList<ForecastEvent>()
        for (s in schedules) {
            var d: LocalDate? = when { s.next != null && !s.next.isBefore(today) -> s.next; s.next != null -> today; else -> nextOccurrence(s.anchor, s.frequency, today) }
            var guard = 0
            while (d != null && !d.isAfter(end) && guard++ < 400) {
                events += ForecastEvent(d, s.label, s.amountPaise, s.income)
                if (freqMonths(s.frequency) == 0) break
                d = nextOccurrence(s.anchor, s.frequency, d.plusDays(1))
            }
        }
        for (c in cardDues) if (!c.date.isBefore(today) && !c.date.isAfter(end)) events += c
        events.sortWith(compareBy<ForecastEvent> { it.date }.thenBy { it.label })
        val byId = cats.associateBy { it.id }
        val hist = DateRange(today.minusDays(90), today.minusDays(1))
        var variableSum = 0L
        for (l in expenseLines(txns, hist)) if (l.t.recurringId == null && !isFixedCategory(l.categoryId, byId)) variableSum += l.amountPaise
        val dailyVariable = divRound(variableSum, 90)
        val knownOut = events.filter { !it.income }.sumOf { it.amountPaise }
        val expectedIn = events.filter { it.income }.sumOf { it.amountPaise }
        val variable = dailyVariable * days
        val series = ArrayList<Pair<LocalDate, Long>>()
        var bal = start; var lowest = start; var lowestDate = today
        for (i in 0 until days) {
            val d = today.plusDays(i.toLong())
            for (e in events) if (e.date == d) bal += if (e.income) e.amountPaise else -e.amountPaise
            bal -= dailyVariable
            series += d to bal; if (bal < lowest) { lowest = bal; lowestDate = d }
        }
        return Forecast(start, days, knownOut, expectedIn, variable, dailyVariable, start - knownOut - variable, start - knownOut - variable + expectedIn, lowest, lowestDate, events, series)
    }

    // ------------------------------------------------------------------ goals (§3.7)
    data class Contribution(val amountPaise: Long, val dateMillis: Long)
    data class GoalReport(val saved: Long, val remaining: Long, val pct: Int, val requiredMonthly: Long?, val monthlyPace: Long, val projectedDate: LocalDate?, val onTrack: Boolean?)
    fun goalReport(targetPaise: Long, contributions: List<Contribution>, targetDate: LocalDate?, today: LocalDate): GoalReport {
        val saved = contributions.sumOf { it.amountPaise }
        val remaining = maxOf(0L, targetPaise - saved)
        val pct = minOf(100, percent(saved, targetPaise) ?: 0)
        val requiredMonthly = targetDate?.let {
            val months = maxOf(1L, (it.year - today.year) * 12L + (it.monthValue - today.monthValue))
            if (remaining == 0L) 0L else divRound(remaining, months)
        }
        val from = today.minusMonths(3)
        val recent = contributions.filter { val d = istDay(it.dateMillis); d.isAfter(from) && !d.isAfter(today) }.sumOf { it.amountPaise }
        val pace = maxOf(0L, divRound(recent, 3))
        val projected = when { remaining == 0L -> today; pace > 0 -> today.plusMonths((remaining + pace - 1) / pace); else -> null }
        return GoalReport(saved, remaining, pct, requiredMonthly, pace, projected, if (targetDate != null && projected != null) !projected.isAfter(targetDate) else null)
    }

    // ------------------------------------------------------------------ goal simulator (1.5.0, spec phase 8)
    /** What-if for one goal: saving [monthly] every month from today. monthsVsTarget > 0 = that many months late, < 0 = early. */
    data class GoalSimulation(val monthlyPaise: Long, val remaining: Long, val months: Int?, val projectedDate: LocalDate?, val onTrack: Boolean?, val monthsVsTarget: Int?)
    fun goalSimulation(targetPaise: Long, contributions: List<Contribution>, targetDate: LocalDate?, today: LocalDate, monthlyPaise: Long): GoalSimulation {
        val remaining = goalReport(targetPaise, contributions, targetDate, today).remaining
        val months: Int? = when { remaining == 0L -> 0; monthlyPaise > 0 -> ((remaining + monthlyPaise - 1) / monthlyPaise).toInt(); else -> null }
        val projected = months?.let { addMonthsKeep(today, it.toLong()) }
        val vs = if (targetDate != null && projected != null) (projected.year - targetDate.year) * 12 + (projected.monthValue - targetDate.monthValue) else null
        return GoalSimulation(maxOf(0L, monthlyPaise), remaining, months, projected, if (targetDate != null && projected != null) !projected.isAfter(targetDate) else null, vs)
    }
    /** Slider scale for the simulator: max = the largest of 2× required, 2× recent pace and remaining ÷ 6, rounded up to ₹1,000 and
     *  never above the remaining amount rounded up to ₹1,000; step ₹500 up to ₹50,000, ₹1,000 up to ₹2 lakh, else ₹5,000. Start = pace, else required. */
    data class SimulatorScale(val max: Long, val step: Long, val start: Long)
    fun goalSimulatorScale(g: GoalReport): SimulatorScale {
        if (g.remaining == 0L) return SimulatorScale(0, 50_000, 0)
        fun up(v: Long, to: Long) = (v + to - 1) / to * to
        val want = maxOf(2 * (g.requiredMonthly ?: 0L), 2 * g.monthlyPace, (g.remaining + 5) / 6, 100_000L)
        val max = minOf(up(want, 100_000), up(g.remaining, 100_000))
        val step = when { max <= 5_000_000 -> 50_000L; max <= 20_000_000 -> 100_000L; else -> 500_000L }
        val start = up(if (g.monthlyPace > 0) g.monthlyPace else g.requiredMonthly ?: (max / 2), step).coerceIn(step, max)
        return SimulatorScale(max, step, start)
    }

    // ------------------------------------------------------------------ spending heatmap (1.5.0, spec phase 8)
    /** One calendar day: gross POSTED expense (as [dailySpend]), how many expenses, intensity 0–4, and whether it is after today. */
    data class HeatDay(val date: LocalDate, val amountPaise: Long, val count: Int, val level: Int, val future: Boolean)
    /** leadingBlanks = empty cells before the first day in a Monday-first week grid. */
    data class Heatmap(val range: DateRange, val leadingBlanks: Int, val days: List<HeatDay>, val total: Long, val max: Long, val spendDays: Int)
    /**
     * Calendar of daily spending for [r] (normally one month). Level 0 = nothing spent; otherwise 1–4 by rank among the
     * days with spending (1 + 4 × days-spending-less ÷ spending-days, integer), so one large rent day does not flatten the rest.
     */
    fun spendHeatmap(txns: List<Txn>, r: DateRange, today: LocalDate): Heatmap {
        val amt = HashMap<LocalDate, Long>(); val cnt = HashMap<LocalDate, Int>()
        for (t in txns) if (t.status == "POSTED" && t.type == "EXPENSE" && inRange(t.dateMillis, r)) {
            val d = istDay(t.dateMillis); amt[d] = (amt[d] ?: 0) + t.amountPaise; cnt[d] = (cnt[d] ?: 0) + 1
        }
        val spent = amt.values.filter { it > 0 }
        val n = spent.size
        val days = (0 until daysBetweenInclusive(r.start, r.end)).map { i ->
            val d = r.start.plusDays(i.toLong()); val a = amt[d] ?: 0L
            val level = if (a <= 0) 0 else minOf(4, 1 + 4 * spent.count { it < a } / n)
            HeatDay(d, a, cnt[d] ?: 0, level, d.isAfter(today))
        }
        return Heatmap(r, r.start.dayOfWeek.value - 1, days, spent.sum(), spent.maxOrNull() ?: 0L, n)
    }
    /** The POSTED expenses behind one heatmap day, largest first (then earliest, then id). */
    fun dayExpenses(txns: List<Txn>, day: LocalDate): List<Txn> =
        txns.filter { it.status == "POSTED" && it.type == "EXPENSE" && istDay(it.dateMillis) == day }
            .sortedWith(compareByDescending<Txn> { it.amountPaise }.thenBy { it.dateMillis }.thenBy { it.id })

    // ------------------------------------------------------------------ essential / discretionary (§3.2)
    data class SpendClasses(val essential: Long, val discretionary: Long, val unclassified: Long)
    fun spendClasses(txns: List<Txn>, cats: List<Category>, classes: Map<String, String>, r: DateRange): SpendClasses {
        val byId = cats.associateBy { it.id }
        var e = 0L; var d = 0L; var u = 0L
        for (l in expenseLines(txns, r)) {
            val cls = classes[l.categoryId] ?: byId[l.categoryId]?.parentId?.let { classes[it] }
            when (cls) { "ESSENTIAL" -> e += l.amountPaise; "DISCRETIONARY" -> d += l.amountPaise; else -> u += l.amountPaise }
        }
        return SpendClasses(e, d, u)
    }

    // ------------------------------------------------------------------ data quality (§3.8)
    data class Confidence(val high: Int, val check: Int, val low: Int)
    data class Quality(
        val bySource: List<Pair<String, Long>>, val confidence: Confidence, val pending: Int, val review: Int, val duplicates: Int,
        val uncategorised: Int, val unknownMerchant: Int, val unmatchedRefunds: Int, val missingAccount: Int, val total: Int,
    )
    fun dataQuality(txns: List<Txn>): Quality {
        val src = LinkedHashMap<String, Long>()
        var high = 0; var check = 0; var low = 0; var pending = 0; var review = 0; var dup = 0; var uncat = 0; var unknown = 0; var unmatched = 0; var missing = 0; var total = 0
        for (t in txns) {
            if (t.status == "REJECTED") continue
            total++
            val s = (t.sources ?: "MANUAL").split(',')[0].ifEmpty { "MANUAL" }; src[s] = (src[s] ?: 0) + 1
            if (s != "MANUAL") { val c = t.confidence ?: 100; if (c >= 95) high++ else if (c >= 80) check++ else low++ }
            when (t.status) { "PENDING_VERIFICATION" -> pending++; "NEEDS_REVIEW" -> review++; "SUSPECTED_DUPLICATE" -> dup++ }
            if (t.status != "POSTED") continue
            if (t.type == "EXPENSE" && (t.categoryId == null || t.categoryId == "other") && t.splits.isEmpty()) uncat++
            if (t.type == "EXPENSE" && t.merchant == null) unknown++
            if (t.type == "REFUND" && t.linkedTxnId == null) unmatched++
            if (t.type != "TRANSFER" && t.accountId == null) missing++
        }
        return Quality(sortDesc(src.entries.map { it.key to it.value }), Confidence(high, check, low), pending, review, dup, uncat, unknown, unmatched, missing, total)
    }

    // ------------------------------------------------------------------ financial health score (§3.1)
    data class HealthInput(val savingsRate: Int?, val adherence: Int?, val liquidity: Long, val emergencyTarget: Long?, val essentialMonthly: Long?, val utilisation: Int?, val burden: Int?, val volatility: Int?)
    data class HealthComponent(val key: String, val weight: Int, val score: Int?, val detail: String)
    data class Health(val score: Int?, val components: List<HealthComponent>, val coveredWeight: Int)
    private fun lin(v: Int, bad: Int, good: Int): Int = divRound((v - bad) * 100L, (good - bad).toLong()).toInt().coerceIn(0, 100)
    fun healthScore(i: HealthInput): Health {
        val em = if (i.emergencyTarget != null && i.emergencyTarget > 0 && i.essentialMonthly != null && i.essentialMonthly > 0) minOf(100, percent(maxOf(0L, i.liquidity), i.emergencyTarget) ?: 0) else null
        val c = listOf(
            HealthComponent("savings", 25, i.savingsRate?.let { lin(it, 0, 30) }, if (i.savingsRate == null) "No income in this period" else "Savings rate ${i.savingsRate}%"),
            HealthComponent("budgets", 20, i.adherence, if (i.adherence == null) "No budgets set" else "${i.adherence}% of budgets within limit"),
            HealthComponent("emergency", 20, em, if (em == null) "Set essential monthly spending and an emergency-fund goal" else "Available money covers $em% of the emergency fund"),
            HealthComponent("debt", 15, i.utilisation?.let { lin(it, 90, 10) }, if (i.utilisation == null) "Add credit limits to your cards" else "Card utilisation ${i.utilisation}%"),
            HealthComponent("recurring", 10, i.burden?.let { lin(it, 60, 20) }, if (i.burden == null) "No income to compare with" else "Recurring payments take ${i.burden}% of income"),
            HealthComponent("stability", 10, i.volatility?.let { lin(it, 200, 50) }, if (i.volatility == null) "Not enough spending days" else "Day-to-day variation ${i.volatility}%"),
        )
        val have = c.filter { it.score != null }; val w = have.sumOf { it.weight }
        return Health(if (w >= 50) divRound(have.sumOf { it.weight.toLong() * it.score!! }, w.toLong()).toInt() else null, c, w)
    }
}
