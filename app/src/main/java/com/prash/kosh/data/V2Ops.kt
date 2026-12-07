package com.prash.kosh.data

import com.prash.kosh.engine.Frequency
import com.prash.kosh.engine.Metrics
import com.prash.kosh.engine.Returns
import com.prash.kosh.engine.Shared
import com.prash.kosh.engine.Tax
import com.prash.kosh.engine.TxnStatus
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit

/*
 * Kosh 2.0 phone operations (twins of web/src/v2.ts): investment returns, cash-flow runway, tax export,
 * shared bills, bills calendar and budgets grouped by subcategory.
 */

private const val DAY = 86_400_000L

private fun freq(s: String) = runCatching { Frequency.valueOf(s) }.getOrDefault(Frequency.ONE_TIME)

// ------------------------------------------------------------------ returns

data class InvestmentReturns(val paid: Long, val received: Long, val xirr: Double?, val cagr: Double?, val toMaturity: Boolean)

suspend fun Repository.investmentReturns(inv: InvestmentEntity): InvestmentReturns? {
    val entries = db.investments().entries(inv.id)
    val cf = entries.map { Returns.Flow(it.dateMillis, if (it.kind == "CONTRIBUTION" || it.kind == "OPENING") -it.amountPaise else it.amountPaise) }.toMutableList()
    val paid = -cf.filter { it.amountPaise < 0 }.sumOf { it.amountPaise }
    var received = cf.filter { it.amountPaise > 0 }.sumOf { it.amountPaise }
    var toMaturity = false
    if (inv.maturityAmountPaise != null && inv.maturityDate != null && inv.status == "ACTIVE") {
        cf += Returns.Flow(LocalDate.parse(inv.maturityDate).noonMillis(), inv.maturityAmountPaise); received += inv.maturityAmountPaise; toMaturity = true
    }
    if (paid == 0L) return null
    return InvestmentReturns(paid, received, Returns.xirr(cf), Returns.cagr(paid, received, cf.minOf { it.dateMillis }, cf.maxOf { it.dateMillis }), toMaturity)
}

// ------------------------------------------------------------------ runway

data class Runway(val start: Long, val dailySpend: Long, val points: List<Pair<Int, Long>>, val zeroInDays: Int?)

/** Bank + cash − card dues, scheduled recurring income/bills, and average day-to-day spending of the last 90 days. */
suspend fun Repository.runway(today: LocalDate = LocalDate.now(java.time.ZoneId.of("Asia/Kolkata"))): Runway {
    val accounts = db.accounts().all().filter { !it.archived && it.isOwnMoney() }
    val txns = db.transactions().all().filter { it.status == TxnStatus.POSTED.name }
    fun balance(a: AccountEntity) = a.openingBalancePaise +
        txns.filter { it.accountId == a.id && it.direction == "CREDIT" || it.toAccountId == a.id && it.direction == "DEBIT" }.sumOf { it.amountPaise } -
        txns.filter { it.accountId == a.id && it.direction == "DEBIT" || it.toAccountId == a.id && it.direction == "CREDIT" }.sumOf { it.amountPaise }
    val start = accounts.sumOf { balance(it) }
    val now = today.noonMillis(); val since = now - 90 * DAY
    val splits = db.extras().allSplits().groupBy { it.transactionId }
    val disc = txns.filter { it.type == "EXPENSE" && it.recurringId == null && it.dateMillis in since..now }
        .sumOf { t -> splits[t.id]?.sumOf { it.amountPaise } ?: t.amountPaise }
    val daily = disc / 90
    val events = mutableListOf<Pair<Int, Long>>()
    for (r in db.recurring().active()) {
        val sign = when (r.type) { "INCOME" -> 1L; "TRANSFER" -> 0L; else -> -1L }
        if (sign == 0L) continue
        val start0 = runCatching { LocalDate.parse(r.startDate) }.getOrNull() ?: continue
        var d = Metrics.nextDue(start0, freq(r.frequency), today)
        var i = 0
        while (d != null && i++ < 400) {
            val day = ChronoUnit.DAYS.between(today, d).toInt()
            if (day > 365) break
            events += day to sign * r.amountPaise
            if (r.frequency == "ONE_TIME") break
            d = Metrics.nextDue(start0, freq(r.frequency), d.plusDays(1))
        }
    }
    fun at(days: Int) = start - daily * days + events.filter { it.first in 0..days }.sumOf { it.second }
    val zero = (0..365).firstOrNull { at(it) < 0 }
    return Runway(start, daily, listOf(30, 90, 365).map { it to at(it) }, zero)
}

// ------------------------------------------------------------------ tax

suspend fun Repository.taxSectionLookup(): (String?) -> String? {
    val cats = db.categories().all().associateBy { it.id }
    val own = db.v5().taxSections().associate { it.categoryId to it.section }
    return { id -> Tax.sectionOf(id, { cats[it]?.parentId }, own) }
}

/** CSV text for a financial year: every counted, non-transfer transaction with its tax section. */
suspend fun Repository.taxCsv(fyStart: Int, onlyDeductible: Boolean): String {
    val months = Metrics.fyMonths(fyStart)
    val from = months.first().startMs(); val to = months.last().endMs()
    val cats = db.categories().all().associateBy { it.id }
    val section = taxSectionLookup()
    fun path(id: String?): String { val c = id?.let { cats[it] } ?: return "Uncategorised"; return c.parentId?.let { cats[it]?.name + " › " + c.name } ?: c.name }
    fun esc(s: String) = if (s.contains(',') || s.contains('"') || s.contains('\n')) "\"" + s.replace("\"", "\"\"") + "\"" else s
    val rows = db.transactions().all().filter { it.status == TxnStatus.POSTED.name && it.dateMillis in from..to && it.type != "TRANSFER" }
        .map { it to section(it.categoryId) }.filter { !onlyDeductible || it.second != null }.sortedBy { it.first.dateMillis }
    val head = "Date,Type,Category,Payee / payer,Amount (₹),Tax section,Note"
    return (listOf(head) + rows.map { (t, s) ->
        listOf(t.dateMillis.toIstDate().toString(), t.type, path(t.categoryId), t.merchantName ?: "", "%.2f".format(t.amountPaise / 100.0), s ?: "", t.note ?: "").joinToString(",") { esc(it) }
    }).joinToString("\n") + "\n"
}

// ------------------------------------------------------------------ shared bills

fun SharedEntryEntity.toEngine() = Shared.Entry(paidBy, amountPaise, Shared.parseShares(shares), isSettlement, settleTo)

suspend fun Repository.groupBalances(groupId: Long): Map<String, Long> {
    val g = db.v5().group(groupId) ?: return emptyMap()
    return Shared.balances(db.v5().entries(groupId).map { it.toEngine() }, Shared.members(g.members))
}

// ------------------------------------------------------------------ bills calendar

data class CalendarItem(val date: LocalDate, val name: String, val amountPaise: Long, val kind: String) // bill, income, loan, policy

suspend fun Repository.monthCalendar(ym: YearMonth): List<CalendarItem> {
    val first = ym.atDay(1); val last = ym.atEndOfMonth()
    val out = mutableListOf<CalendarItem>()
    for (r in db.recurring().active()) {
        val s = runCatching { LocalDate.parse(r.startDate) }.getOrNull() ?: continue
        var d = Metrics.nextDue(s, freq(r.frequency), first); var i = 0
        while (d != null && !d.isAfter(last) && i++ < 31) {
            out += CalendarItem(d, r.name, r.amountPaise, if (r.categoryId == LOAN_CATEGORY) "loan" else if (r.type == "INCOME") "income" else "bill")
            if (r.frequency == "ONE_TIME") break
            d = Metrics.nextDue(s, freq(r.frequency), d.plusDays(1))
        }
    }
    for (inv in db.investments().all().filter { it.status == "ACTIVE" && it.installmentPaise != null }) {
        val s = runCatching { LocalDate.parse(inv.startDate) }.getOrNull() ?: continue
        val d = Metrics.nextDue(s, freq(inv.frequency), first)
        if (d != null && !d.isAfter(last)) out += CalendarItem(d, inv.name, inv.installmentPaise!!, "policy")
    }
    return out.sortedWith(compareBy({ it.date }, { it.name }))
}
