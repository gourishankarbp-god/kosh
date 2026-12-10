package com.prash.kosh.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.KoshApp
import com.prash.kosh.data.MonthTypeTotal
import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Analytics.DateRange
import com.prash.kosh.engine.Metrics
import com.prash.kosh.engine.Money
import com.prash.kosh.engine.SeedData
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.ChangeChip
import com.prash.kosh.ui.components.Figure
import com.prash.kosh.ui.components.IST
import com.prash.kosh.ui.components.KeyValue
import com.prash.kosh.ui.components.KpiTile
import com.prash.kosh.ui.components.MetricRow
import com.prash.kosh.ui.components.Progress
import com.prash.kosh.ui.components.SectionCard
import com.prash.kosh.ui.components.SimpleBars
import com.prash.kosh.ui.components.hidden
import com.prash.kosh.ui.theme.Expense
import com.prash.kosh.ui.theme.Income
import com.prash.kosh.ui.theme.Invest
import com.prash.kosh.ui.theme.forTheme
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter

private val mon = DateTimeFormatter.ofPattern("MMM")
private fun rs(p: Long) = Money.format(p, showPaise = false)

/**
 * Kosh Insights (spec §4.3) for any period: summary with comparison, spending patterns (weekday/weekend, time of day,
 * small purchases, concentration, median, volatility), budget projection, recurring expense ratio, quick-commerce
 * burn rate, fixed vs variable and a month-by-month table. All figures are calculated on the phone (engine/Analytics).
 */
@Composable
fun InsightsScreen(
    main: MainViewModel, onBack: (() -> Unit)?,
    onOpenAccounts: (() -> Unit)? = null, onOpenRecurring: (() -> Unit)? = null, onOpenReview: (() -> Unit)? = null,
    onOpenTxn: ((Long) -> Unit)? = null,
) {
    val app = KoshApp.get(LocalContext.current)
    val today = LocalDate.now(IST)
    var preset by remember { mutableStateOf(PeriodPreset.parse(app.settings.homePeriod)) }
    var custom by remember { mutableStateOf<DateRange?>(null) }
    var includeFood by remember { mutableStateOf(app.settings.burnIncludesFoodDelivery) }
    val range = preset.range(today, custom)
    val cut = DateRange(range.start, if (today.isBefore(range.end)) today else range.end)
    val prevRange = Analytics.comparablePrevious(cut)
    val input = rememberAnalyticsInput(main, DateRange(prevRange.start, range.end))
    val cats by main.categoriesById.collectAsState()
    val sum = Analytics.summary(input.txns, range, input.archives)
    val sumCut = Analytics.summary(input.txns, cut, input.archives)
    val prev = Analytics.summary(input.txns, prevRange, input.archives)
    val profiles = rememberProfiles(main)
    val small = com.prash.kosh.data.Prefs.smallTicket(profiles.prefs)
    val b = Analytics.behaviour(input.txns, input.cats, range, today, small,
        com.prash.kosh.data.Prefs.nightStart(profiles.prefs), com.prash.kosh.data.Prefs.nightEnd(profiles.prefs))
    val daily = Analytics.dailySpend(input.txns, range, today)

    // ---- 1.3.0 inputs: the last 6 months (forecast, subscriptions, average income), accounts, rules, plans, goals.
    val recent = rememberAnalyticsInput(main, DateRange(today.withDayOfMonth(1).minusMonths(5), today))
    val db = main.repo.db
    val accounts by main.accounts.collectAsState()
    val flows by db.transactions().observeAccountFlows().collectAsState(initial = emptyList())
    val rules by db.recurring().observeAll().collectAsState(initial = emptyList())
    val plans by db.investments().observeAll().collectAsState(initial = emptyList())
    val planTotals by db.investments().observeTotals().collectAsState(initial = emptyList())
    val goals by db.goals().observeActive().collectAsState(initial = emptyList())
    val money = moneySummary(accounts, flows)
    val byAcct = flows.associateBy { it.accountId }
    val cardReports = accounts.filter { it.kind == "CARD" }.map { a -> a.name to Analytics.cardReport(cardInput(a, balanceOf(a, byAcct[a.id]), profiles.cards[a.id]), input.txns, input.cats, range, today) }
    val cardsTotal = Analytics.cardsUtilisation(cardReports.map { it.second })
    val avgIncome = (1..3).sumOf { Analytics.summary(recent.txns, DateRange.month(YearMonth.from(today).minusMonths(it.toLong()))).income } / 3
    val ruleInputs = rules.map { Analytics.Rule(it.id.toString(), it.name, it.type, it.amountPaise, it.frequency, it.active,
        runCatching { LocalDate.parse(it.nextDueDate) }.getOrNull(), LocalDate.parse(it.startDate), it.merchantKey) }
    val recurringR = Analytics.recurringReport(ruleInputs, recent.txns, avgIncome)
    val known = (rules.map { it.name.lowercase() } + rules.mapNotNull { it.merchantKey?.lowercase() }).toSet()
    val candidates = Analytics.recurringCandidates(recent.txns, today, known)
    val schedules = com.prash.kosh.data.schedulesFor(rules, plans, planTotals.associate { it.investmentId to it.lastContribution }, today)
    val dues = com.prash.kosh.data.cardDueEvents(profiles.cards, accounts.associate { it.id to it.name })
    val fc = Analytics.forecast(money.available, today, schedules, dues, recent.txns, recent.cats)
    val flowMonths = generateSequence(YearMonth.from(range.start)) { it.plusMonths(1) }.takeWhile { !it.isAfter(YearMonth.from(minOf(range.end, today))) }.toList()
    val cashFlow = Analytics.cashFlowByMonth(input.txns, flowMonths, input.archives)
    val cashId = accounts.firstOrNull { it.kind == "CASH" }?.id?.toString()
    val moves = Analytics.cashMoves(input.txns, cashId, range)
    val classes = Analytics.spendClasses(input.txns, input.cats, profiles.classes, range)
    val quality = Analytics.dataQuality(recent.txns)
    val budgetRowsNow = rememberBudgetRows(main, YearMonth.from(today))
    val adherence = Analytics.budgetSummary(budgetRowsNow.map { Analytics.Budget(it.categoryId, it.availablePaise, it.spentPaise) }, DateRange.month(YearMonth.from(today)), today).adherence
    val health = Analytics.healthScore(Analytics.HealthInput(sum.savingsRate, adherence, money.available, goals.firstOrNull { it.kind == "EMERGENCY" }?.targetPaise,
        com.prash.kosh.data.Prefs.long(profiles.prefs, com.prash.kosh.data.Prefs.ESSENTIAL_MONTHLY), cardsTotal.utilisation, recurringR.burden, b.volatility))
    var settings by remember { mutableStateOf(false) }
    var classify by remember { mutableStateOf(false) }

    // Month buckets for the charts (existing recurring / burn analysis).
    val months: List<YearMonth> = generateSequence(YearMonth.from(range.start)) { it.plusMonths(1) }.takeWhile { !it.isAfter(YearMonth.from(range.end)) }.toList()
    val multiMonth = months.size > 1
    val from = range.startMillis(); val to = range.endMillis()
    val burnCats = if (includeFood) SeedData.QUICK_COMMERCE + SeedData.FOOD_DELIVERY else SeedData.QUICK_COMMERCE
    val dao = main.repo.db.transactions()
    val totals by remember(from, to) { dao.observeMonthlyTotalsBetween(from, to) }.collectAsState(initial = emptyList())
    val recurring by remember(from, to) { dao.observeMonthlyRecurring(from, to) }.collectAsState(initial = emptyList())
    val burn by remember(from, to, includeFood) { dao.observeMonthlyInCategories(from, to, burnCats) }.collectAsState(initial = emptyList())
    val prevBurn by remember(prevRange, includeFood) { dao.observeMonthlyInCategories(prevRange.startMillis(), prevRange.endMillis(), burnCats) }.collectAsState(initial = emptyList())
    val topMerchants by remember(from, to, includeFood) { dao.observeTopMerchantsIn(from, to, burnCats) }.collectAsState(initial = emptyList())
    val archived by main.repo.db.extras().observeArchive().collectAsState(initial = emptyList())
    val archFull = archived.associateBy { YearMonth.parse(it.month) }
    fun archivedValue(m: YearMonth, kind: String): Long = archFull[m]?.let { a ->
        when (kind) { "INCOME" -> a.income; "EXPENSE" -> a.expense; "REFUND" -> a.refunds; "INVESTMENT" -> a.invested
            "RECURRING" -> a.recurring; "BURN" -> a.quickCommerce; else -> 0 } } ?: 0
    fun sumOf(list: List<MonthTypeTotal>, ms: List<YearMonth>, type: String? = null, archKind: String? = type): Long =
        list.filter { (type == null || it.type == type) && YearMonth.parse(it.month) in ms }.sumOf { it.total } +
            (archKind?.let { k -> ms.sumOf { m -> archivedValue(m, k) } } ?: 0L)
    fun expenses(ms: List<YearMonth>) = (sumOf(totals, ms, "EXPENSE") - sumOf(totals, ms, "REFUND")).coerceAtLeast(0)
    val periodRecurring = sumOf(recurring, months, archKind = "RECURRING")
    val ratio = Metrics.recurringExpenseRatio(periodRecurring, sum.netExpense)
    val burnSpent = sumOf(burn, months, archKind = "BURN")
    val rate = Metrics.burnRate(burnSpent, range.start, range.end, today)
    val name = { id: String -> cats[id]?.name ?: id }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("Insights", onBack) }
        item {
            PeriodSelector(preset, custom) { p, c -> preset = p; custom = c; app.settings.homePeriod = p.name }
            Text(range.label() + " · compared with " + prevRange.label(), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (sum.archivedMonths > 0) Text("${sum.archivedMonths} archived month(s) add their totals; patterns below use the last 12 months only.",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }

        // ---------------------------------------------------------- financial health overview (§3.1)
        item {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    KpiTile("Income", rs(sum.income), Modifier.weight(1f), valueColor = Income.forTheme(), change = Analytics.changePercent(sumCut.income, prev.income))
                    KpiTile("Net expenses", rs(sum.netExpense), Modifier.weight(1f), valueColor = Expense.forTheme(),
                        change = Analytics.changePercent(sumCut.netExpense, prev.netExpense), goodWhenUp = false)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    KpiTile("Net savings", rs(sum.netSavings), Modifier.weight(1f))
                    KpiTile("Savings rate", sum.savingsRate?.let { "$it%" } ?: "N/A", Modifier.weight(1f), isAmount = false,
                        sub = if (sum.savingsRate == null) "No income in this period" else prev.savingsRate?.let { "was $it% before" })
                }
            }
        }
        item {
            SectionCard(title = "Totals") {
                MetricRow("Gross expenses", hidden(rs(sum.grossExpense)), sub = "Before refunds")
                MetricRow("Refunds", hidden(rs(sum.refunds)), sub = b.refundRatio?.let { "$it% of gross expenses" })
                MetricRow("Invested & premiums", hidden(rs(sum.invested)), sub = "Shown separately, not spending", valueColor = Invest.forTheme())
                MetricRow("Transfers between your accounts", hidden(rs(sum.transfers)), sub = "ATM, card bills, own accounts — not income or spending")
                val ytd = Analytics.summary(input.txns, Analytics.fyRange(today).let { DateRange(it.start, today) }, input.archives)
                MetricRow("Saved so far this financial year", hidden(rs(ytd.netSavings)), sub = Metrics.fyLabel(Metrics.fyStartYear(today)))
            }
        }

        item { HealthCard(health) { settings = true } }

        // ---------------------------------------------------------- spending patterns (§3.2)
        item {
            SectionCard(title = "Spending patterns") {
                if (b.count == 0) { Text("No saved expenses in this period yet.", fontSize = 13.sp); return@SectionCard }
                MetricRow("Daily average", hidden(rs(b.dailyAverage)), sub = "Net spending over ${b.days} calendar day${if (b.days == 1) "" else "s"}")
                MetricRow("Weekly average", hidden(rs(b.weeklyAverage)))
                MetricRow("Transactions", "${b.count}")
                b.averageValue?.let { MetricRow("Average transaction", hidden(rs(it))) }
                b.medianValue?.let { MetricRow("Typical (median) transaction", hidden(rs(it)), sub = "Less affected by one-off large payments") }
                b.largest?.let { MetricRow("Largest", hidden(rs(it.amountPaise)), sub = it.merchant) }
                b.volatility?.let { MetricRow("Day-to-day variation", "$it%", sub = "How uneven daily spending is (lower = steadier)") }
                if (daily.size > 1) {
                    Spacer(Modifier.height(8.dp))
                    val step = (daily.size / 31).coerceAtLeast(1)
                    SimpleBars(daily.chunked(step).map { c -> c.first().first.format(DateTimeFormatter.ofPattern(if (step > 1) "d MMM" else "d")) to c.sumOf { it.second } },
                        MaterialTheme.colorScheme.primary)
                    Text(if (step > 1) "Spending per $step days" else "Spending per day", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        // ---------------------------------------------------------- spending calendar (1.5.0)
        item { SpendHeatmapCard(main, YearMonth.from(if (today.isBefore(range.end)) today else range.end), today, name, onOpenTxn) }
        if (b.count > 0) item {
            SectionCard(title = "When you spend") {
                val total = (b.weekday.total + b.weekend.total).coerceAtLeast(1)
                MetricRow("Weekdays", hidden(rs(b.weekday.total)), sub = "${b.weekday.count} payments · ${Analytics.percent(b.weekday.total, total)}%")
                MetricRow("Weekends", hidden(rs(b.weekend.total)), sub = "${b.weekend.count} payments · ${Analytics.percent(b.weekend.total, total)}%")
                HorizontalDivider(Modifier.padding(vertical = 4.dp), color = MaterialTheme.colorScheme.outlineVariant)
                listOf("Morning (5 am–12)" to b.bands.morning, "Afternoon (12–5 pm)" to b.bands.afternoon, "Evening (5–10 pm)" to b.bands.evening, "Night (10 pm–5 am)" to b.bands.night)
                    .forEach { (l, v) -> BandRow(l, v, total) }
                Text("Timing is a pattern, not a judgement. Times come from the bank message or when you saved the entry.",
                    fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
            }
        }
        if (b.count > 0) item {
            SectionCard(title = "Small purchases & concentration") {
                MetricRow("Purchases under ${rs(small)}", hidden(rs(b.smallTicket.total)), sub = "${b.smallTicket.count} payments")
                b.merchantConcentration?.let { MetricRow("Top 3 merchants", "$it% of spending", sub = b.topMerchants.joinToString { it.first }) }
                b.categoryConcentration?.let { MetricRow("Top 3 categories", "$it% of spending", sub = b.topCategories.joinToString { name(it.first) }) }
                MetricRow("Fixed (categories marked fixed)", hidden(rs(b.fixed)))
                MetricRow("Variable", hidden(rs(b.variable)))
            }
        }

        if (b.count > 0) item { ClassesCard(classes) { classify = true } }
        item { CashFlowCard(cashFlow, fc, moves) }
        item { CardsCard(cardReports, cardsTotal) { onOpenAccounts?.invoke() } }
        item { RecurringCard(recurringR, rules.associate { it.id.toString() to it.name }, candidates) { onOpenRecurring?.invoke() } }
        item { QualityCard(quality, app.sync.state.lastSyncAt, app.settings.lastBackupAt) { onOpenReview?.invoke() } }

        // ---------------------------------------------------------- budget projection (§3.3)
        if (range.start <= today && !range.end.isBefore(today)) item {
            val month = YearMonth.from(today)
            val rows = rememberBudgetRows(main, month)
            if (rows.isNotEmpty()) {
                val g = Analytics.budgetSummary(rows.map { Analytics.Budget(it.categoryId, it.availablePaise, it.spentPaise) }, DateRange.month(month), today)
                SectionCard(title = "Budgets this month") {
                    Progress(g.utilisation ?: 0)
                    MetricRow("Used", "${g.utilisation ?: 0}%", sub = "${hidden(rs(g.spent))} of ${hidden(rs(g.available))}")
                    g.safeDaily?.let { MetricRow("Safe to spend per day", hidden(rs(it)), sub = "${g.daysLeft} days left, today included") }
                    g.projected?.let { MetricRow("Projected month-end spend", hidden(rs(it)), sub = "Estimate at the current pace",
                        valueColor = if (g.overrunLikely) Expense.forTheme() else MaterialTheme.colorScheme.onSurface) }
                    if (g.overrunLikely) Text("At this pace, total budgeted spending may pass the limit before month-end.", fontSize = 12.sp, color = Expense.forTheme())
                    g.adherence?.let { MetricRow("Budgets within limit", "$it%") }
                }
            }
        }

        // ---------------------------------------------------------- recurring expense ratio
        item {
            SectionCard(title = "Recurring expense ratio") {
                Row {
                    Figure(range.label(), ratio?.let { "$it%" } ?: "—", Modifier.weight(1f), sub = "of spending went to recurring payments")
                    Figure("Recurring", hidden(rs(periodRecurring)), Modifier.weight(1f), sub = "of ${hidden(rs(sum.netExpense))} spent")
                }
                Analytics.percent(periodRecurring, sum.income)?.let {
                    Text("That is $it% of your income (recurring burden).", fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
                }
                if (multiMonth) {
                    Spacer(Modifier.height(10.dp))
                    SimpleBars(months.map { m -> m.format(mon) to (Metrics.recurringExpenseRatio(sumOf(recurring, listOf(m), archKind = "RECURRING"), expenses(listOf(m))) ?: 0).toLong() },
                        Invest.forTheme()) { "$it%" }
                }
                Text("Recurring = categories marked fixed plus payments matched to a recurring payment.",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
            }
        }

        // ---------------------------------------------------------- discretionary burn rate
        item {
            SectionCard(title = "Quick-commerce burn rate") {
                Row {
                    Figure("Per day", hidden(rs(rate.perDayPaise)), Modifier.weight(1f), color = Expense.forTheme(), sub = "over ${rate.daysElapsed} of ${rate.daysInPeriod} days")
                    Figure("This period", hidden(rs(burnSpent)), Modifier.weight(1f),
                        sub = if (rate.daysElapsed < rate.daysInPeriod && rate.daysElapsed > 0) "heading for ${hidden(rs(rate.projectedPaise))}" else null)
                }
                val prevBurnSpent = prevBurn.sumOf { it.total }
                Analytics.changePercent(Metrics.burnRate(burnSpent, cut.start, cut.end, today).spentPaise, prevBurnSpent)?.let {
                    Row(Modifier.padding(top = 6.dp)) { ChangeChip(it, goodWhenUp = false) }
                }
                if (multiMonth) { Spacer(Modifier.height(10.dp)); SimpleBars(months.map { m -> m.format(mon) to sumOf(burn, listOf(m), archKind = "BURN") }, Expense.forTheme()) }
                if (topMerchants.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    Text("Where it went", style = MaterialTheme.typography.labelLarge)
                    topMerchants.forEach { KeyValue(it.categoryId ?: "Unknown", hidden(rs(it.total))) }
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 8.dp).clickable {
                    includeFood = !includeFood; app.settings.burnIncludesFoodDelivery = includeFood
                }) {
                    Switch(includeFood, { includeFood = it; app.settings.burnIncludesFoodDelivery = it })
                    Text("  Include food delivery (Swiggy, Zomato)", fontSize = 13.sp)
                }
                Text("Quick commerce = Blinkit, Zepto, Instamart, BB Now, Flipkart Minutes, Amazon Now and anything you put in Groceries › Quick commerce.",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }

        // ---------------------------------------------------------- month by month
        if (multiMonth) item {
            SectionCard(title = "Month by month") {
                Row { listOf("Month", "Income", "Spent", "Saved").forEachIndexed { i, h ->
                    Text(h, Modifier.weight(if (i == 0) 0.8f else 1f), fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                        textAlign = if (i == 0) TextAlign.Start else TextAlign.End) } }
                HorizontalDivider(Modifier.padding(vertical = 4.dp))
                months.filter { it <= YearMonth.from(today) }.forEach { m ->
                    val inc = sumOf(totals, listOf(m), "INCOME"); val exp = expenses(listOf(m))
                    Row(Modifier.padding(vertical = 3.dp)) {
                        Text(m.format(mon), Modifier.weight(0.8f), fontSize = 13.sp)
                        Text(hidden(Money.compact(inc)), Modifier.weight(1f), fontSize = 13.sp, textAlign = TextAlign.End, color = Income.forTheme())
                        Text(hidden(Money.compact(exp)), Modifier.weight(1f), fontSize = 13.sp, textAlign = TextAlign.End, color = Expense.forTheme())
                        Text(hidden(Money.compact(inc - exp)), Modifier.weight(1f), fontSize = 13.sp, textAlign = TextAlign.End)
                    }
                }
            }
        }
        item { Spacer(Modifier.height(24.dp)) }
    }
    if (settings) InsightSettingsDialog(main, profiles.prefs) { settings = false }
    if (classify) ClassifyDialog(main, profiles.classes) { classify = false }
}

@Composable
private fun BandRow(label: String, value: Long, total: Long) {
    val pct = Analytics.percent(value, total) ?: 0
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Row { Text(label, Modifier.weight(1f), fontSize = 13.sp); Text("${hidden(rs(value))} · $pct%", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
        Progress(pct, Modifier.padding(top = 3.dp), color = MaterialTheme.colorScheme.primary)
    }
}
