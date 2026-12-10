package com.prash.kosh.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.data.AccountEntity
import com.prash.kosh.data.CardProfileEntity
import com.prash.kosh.data.Prefs
import com.prash.kosh.data.latestCards
import com.prash.kosh.data.saveCardProfile
import com.prash.kosh.data.setPref
import com.prash.kosh.data.setSpendClass
import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Money
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.MetricRow
import com.prash.kosh.ui.components.Progress
import com.prash.kosh.ui.components.SectionCard
import com.prash.kosh.ui.components.SimpleBars
import com.prash.kosh.ui.components.hidden
import com.prash.kosh.ui.theme.Expense
import com.prash.kosh.ui.theme.Income
import com.prash.kosh.ui.theme.Warning
import com.prash.kosh.ui.theme.forTheme
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.format.DateTimeFormatter

private fun rs(p: Long) = Money.format(p, showPaise = false)
private val dmy = DateTimeFormatter.ofPattern("d MMM yyyy")
private val dm = DateTimeFormatter.ofPattern("d MMM")

/** The v5 tables, live: newest details per card, category classes and shared preferences. */
data class Profiles(val cards: Map<Long, CardProfileEntity> = emptyMap(), val classes: Map<String, String> = emptyMap(), val prefs: Map<String, String> = emptyMap())

@Composable
fun rememberProfiles(main: MainViewModel): Profiles {
    val p = main.repo.db.profiles()
    val cards by p.observeCards().collectAsState(initial = emptyList())
    val classes by p.observeClasses().collectAsState(initial = emptyList())
    val prefs by p.observePrefs().collectAsState(initial = emptyList())
    return Profiles(latestCards(cards), classes.associate { it.categoryId to it.spendClass }, prefs.filter { it.value.isNotEmpty() }.associate { it.key to it.value })
}

fun cardInput(a: AccountEntity, balance: Long, p: CardProfileEntity?) = Analytics.Card(
    a.id.toString(), balance, p?.creditLimitPaise, p?.statementBalancePaise, p?.totalDuePaise, p?.minDuePaise,
    p?.dueDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() },
)

// ------------------------------------------------------------------ health score

/** Health score for a period, from the same inputs Insights uses (so Home and Insights always agree). */
@Composable
fun rememberHealth(main: MainViewModel, savingsRate: Int?, volatility: Int?, today: LocalDate): Analytics.Health {
    val db = main.repo.db
    val profiles = rememberProfiles(main)
    val accounts by main.accounts.collectAsState()
    val flows by db.transactions().observeAccountFlows().collectAsState(initial = emptyList())
    val rules by db.recurring().observeAll().collectAsState(initial = emptyList())
    val goals by db.goals().observeActive().collectAsState(initial = emptyList())
    val recent = rememberAnalyticsInput(main, Analytics.DateRange(today.withDayOfMonth(1).minusMonths(3), today))
    val money = moneySummary(accounts, flows)
    val byAcct = flows.associateBy { it.accountId }
    val util = Analytics.cardsUtilisation(accounts.filter { it.kind == "CARD" }.map { a ->
        Analytics.cardReport(cardInput(a, balanceOf(a, byAcct[a.id]), profiles.cards[a.id]), emptyList(), emptyList(), Analytics.DateRange(today, today), today) }).utilisation
    val avgIncome = (1..3).sumOf { Analytics.summary(recent.txns, Analytics.DateRange.month(java.time.YearMonth.from(today).minusMonths(it.toLong()))).income } / 3
    val burden = Analytics.recurringReport(rules.map { Analytics.Rule(it.id.toString(), it.name, it.type, it.amountPaise, it.frequency, it.active, null, LocalDate.parse(it.startDate), it.merchantKey) },
        emptyList(), avgIncome).burden
    val month = java.time.YearMonth.from(today)
    val rows = rememberBudgetRows(main, month)
    val adherence = Analytics.budgetSummary(rows.map { Analytics.Budget(it.categoryId, it.availablePaise, it.spentPaise) }, Analytics.DateRange.month(month), today).adherence
    return Analytics.healthScore(Analytics.HealthInput(savingsRate, adherence, money.available, goals.firstOrNull { it.kind == "EMERGENCY" }?.targetPaise,
        Prefs.long(profiles.prefs, Prefs.ESSENTIAL_MONTHLY), util, burden, volatility))
}

/** One-line summary for Home: score plus what is missing. */
@Composable
fun HealthSummaryCard(h: Analytics.Health, onClick: () -> Unit) {
    SectionCard(Modifier.clickable(onClick = onClick), title = "Financial health") {
        if (h.score == null) Text("Add budgets, card limits or an emergency-fund goal to get a score.", fontSize = 13.sp)
        else Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${h.score}", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold,
                color = when { h.score >= 70 -> Income.forTheme(); h.score >= 45 -> Warning.forTheme(); else -> Expense.forTheme() })
            Text(" / 100 · " + when { h.score >= 70 -> "Healthy"; h.score >= 45 -> "Fair"; else -> "Needs attention" }, fontSize = 14.sp)
        }
        val weakest = h.components.filter { it.score != null }.minByOrNull { it.score!! }
        weakest?.let { Text("Weakest: ${it.detail}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        val missing = h.components.count { it.score == null }
        if (missing > 0) Text("$missing part${if (missing == 1) "" else "s"} missing data · tap for details", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun HealthCard(h: Analytics.Health, onSetUp: (() -> Unit)? = null) {
    SectionCard(title = "Financial health") {
        if (h.score == null) Text("Not enough information yet for a fair score. Add the items below and it appears.", fontSize = 13.sp)
        else Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${h.score}", style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Bold,
                color = when { h.score >= 70 -> Income.forTheme(); h.score >= 45 -> Warning.forTheme(); else -> Expense.forTheme() })
            Text(" / 100", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.weight(1f))
            Text(when { h.score >= 70 -> "Healthy"; h.score >= 45 -> "Fair"; else -> "Needs attention" }, fontWeight = FontWeight.SemiBold)
        }
        val names = mapOf("savings" to "Savings rate", "budgets" to "Budget adherence", "emergency" to "Emergency money", "debt" to "Card use", "recurring" to "Recurring burden", "stability" to "Spending stability")
        h.components.forEach { c ->
            Column(Modifier.padding(top = 8.dp)) {
                Row { Text("${names[c.key]} · ${c.weight}%", Modifier.weight(1f), fontSize = 13.sp); Text(c.score?.let { "$it/100" } ?: "missing", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
                if (c.score != null) Progress(c.score, Modifier.padding(vertical = 3.dp), color = MaterialTheme.colorScheme.primary)
                Text(c.detail, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Text("Weights are Kosh's design choices, not a financial standard. Only components with data count (${h.coveredWeight}% of the weight).",
            fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
        if (onSetUp != null) TextButton(onClick = onSetUp) { Text("Insight settings") }
    }
}

// ------------------------------------------------------------------ cash flow

@Composable
fun CashFlowCard(months: List<Analytics.MonthFlow>, f: Analytics.Forecast, moves: Analytics.CashMoves) {
    SectionCard(title = "Cash flow") {
        if (months.size > 1) {
            SimpleBars(months.map { it.month.substring(5) to maxOf(0L, it.net) }, Income.forTheme())
            val neg = months.count { it.net < 0 }
            Text("Net = income + refunds − spending − investments, per month. ${months.size - neg} positive, $neg negative month${if (neg == 1) "" else "s"}.",
                fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            months.filter { it.net < 0 }.forEach { MetricRow("${it.month} was negative", hidden(rs(it.net)), valueColor = Expense.forTheme()) }
        }
        MetricRow("Cash withdrawn", hidden(rs(moves.withdrawn)), sub = "Bank → cash, not spending")
        MetricRow("Spent in cash", hidden(rs(moves.spent)))
        if (moves.deposited > 0) MetricRow("Cash deposited", hidden(rs(moves.deposited)))
        HorizontalDivider(Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.outlineVariant)
        Text("Next 30 days (estimate)", style = MaterialTheme.typography.titleSmall)
        MetricRow("Available now", hidden(rs(f.start)))
        MetricRow("Known payments", "−" + hidden(rs(f.knownOut)), sub = "${f.events.count { !it.income }} recurring payments, premiums and card dues")
        MetricRow("Everyday spending", "−" + hidden(rs(f.variable)), sub = "${hidden(rs(f.dailyVariable))} a day, from the last 90 days")
        MetricRow("Expected income", "+" + hidden(rs(f.expectedIn)), sub = "Recurring income you set up — not confirmed")
        MetricRow("In 30 days, without that income", hidden(rs(f.endWithoutIncome)), valueColor = if (f.endWithoutIncome < 0) Expense.forTheme() else MaterialTheme.colorScheme.onSurface)
        MetricRow("In 30 days, with it", hidden(rs(f.endWithIncome)))
        if (f.lowest < 0) Text("Money may run short around ${f.lowestDate.format(dm)} (${hidden(rs(f.lowest))}).", fontSize = 12.sp, color = Expense.forTheme())
        f.events.take(6).forEach { e -> MetricRow("${e.date.format(dm)} · ${e.label}", (if (e.income) "+" else "−") + hidden(rs(e.amountPaise))) }
        Text("Credit limits are never counted as money.", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

// ------------------------------------------------------------------ cards

@Composable
fun CardsCard(reports: List<Pair<String, Analytics.CardReport>>, total: Analytics.CardsUtilisation, onEdit: () -> Unit) {
    if (reports.isEmpty()) return
    SectionCard(Modifier.clickable(onClick = onEdit), title = "Credit cards") {
        total.utilisation?.let { u ->
            MetricRow("Overall use of limits", "$u%", sub = "${hidden(rs(total.outstanding))} of ${hidden(rs(total.limit))}" + if (total.withoutLimit > 0) " · ${total.withoutLimit} card(s) without a limit left out" else "")
            Progress(u)
        } ?: Text("Add each card's credit limit (tap here) to see how much of it you use.", fontSize = 13.sp)
        reports.forEach { (name, c) ->
            HorizontalDivider(Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.outlineVariant)
            Text(name, fontWeight = FontWeight.SemiBold)
            MetricRow("Owed now (from transactions)", hidden(rs(c.outstanding)))
            c.limit?.let { MetricRow("Limit · available", "${hidden(rs(it))} · ${hidden(rs(c.available ?: 0))}", sub = c.utilisation?.let { u -> "$u% used" }) }
            MetricRow("Spent this period", hidden(rs(c.spend)), sub = "Bill payments ${hidden(rs(c.payments))} are transfers, not spending")
            if (c.fees + c.interest > 0) MetricRow("Fees and interest", hidden(rs(c.fees + c.interest)), valueColor = Expense.forTheme())
            c.totalDue?.let { MetricRow("Statement: total due", hidden(rs(it)), sub = c.minDue?.let { m -> "Minimum due ${hidden(rs(m))} — paying only this costs interest" }) }
            c.dueDate?.let { d ->
                MetricRow("Due date", d.format(dmy), sub = c.daysToDue?.let { n -> if (n < 0) "${-n} days ago" else if (n == 0) "today" else "in $n days" },
                    valueColor = if (c.dueSoon) Warning.forTheme() else MaterialTheme.colorScheme.onSurface)
            }
        }
    }
}

/** Limit and the latest statement, as printed on it. Nothing here is guessed by Kosh. */
@Composable
fun CardDetailsDialog(main: MainViewModel, account: AccountEntity, existing: CardProfileEntity?, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var limit by remember { mutableStateOf(paiseText(existing?.creditLimitPaise)) }
    var stmt by remember { mutableStateOf(paiseText(existing?.statementBalancePaise)) }
    var total by remember { mutableStateOf(paiseText(existing?.totalDuePaise)) }
    var min by remember { mutableStateOf(paiseText(existing?.minDuePaise)) }
    var stmtDate by remember { mutableStateOf(existing?.statementDate?.let { LocalDate.parse(it) }) }
    var due by remember { mutableStateOf(existing?.dueDate?.let { LocalDate.parse(it) }) }
    AlertDialog(
        onDismissRequest = onDone,
        title = { Text("Card details · ${account.name}") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Copy these from your card app or statement. Leave anything you don't know empty — Kosh never guesses them.", fontSize = 12.sp)
                Money2("Credit limit (₹)", limit) { limit = it }
                DateField("Statement date", stmtDate, { stmtDate = it }, allowClear = true)
                Money2("Statement balance (₹)", stmt) { stmt = it }
                Money2("Total amount due (₹)", total) { total = it }
                Money2("Minimum amount due (₹)", min) { min = it }
                DateField("Payment due date", due, { due = it }, allowClear = true)
            }
        },
        confirmButton = {
            TextButton(onClick = {
                scope.launch {
                    main.repo.saveCardProfile(CardProfileEntity(accountId = account.id, creditLimitPaise = Money.parseToPaise(limit), statementDate = stmtDate?.toString(),
                        statementBalancePaise = Money.parseToPaise(stmt), totalDuePaise = Money.parseToPaise(total), minDuePaise = Money.parseToPaise(min),
                        dueDate = due?.toString(), statementDay = stmtDate?.dayOfMonth, dueDay = due?.dayOfMonth, updatedAt = System.currentTimeMillis()))
                    onDone()
                }
            }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDone) { Text("Cancel") } },
    )
}

@Composable
private fun Money2(label: String, value: String, onChange: (String) -> Unit) =
    OutlinedTextField(value, onChange, label = { Text(label) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), modifier = Modifier.fillMaxWidth())

// ------------------------------------------------------------------ recurring

@Composable
fun RecurringCard(r: Analytics.RecurringReport, ruleNames: Map<String, String>, candidates: List<Analytics.Candidate>, onOpen: () -> Unit) {
    SectionCard(Modifier.clickable(onClick = onOpen), title = "Recurring payments & subscriptions") {
        MetricRow("Committed each month", hidden(rs(r.monthlyExpense)), sub = "${r.activeCount} active rules · monthly equivalent")
        MetricRow("Committed each year", hidden(rs(r.annualExpense)))
        r.burden?.let { MetricRow("Share of income", "$it%", sub = "Recurring burden (recurring ÷ average monthly income)") }
        r.changes.forEach { c ->
            MetricRow("${ruleNames[c.ruleId] ?: "A payment"} changed", "${if (c.pct > 0) "+" else ""}${c.pct}%",
                sub = "Set at ${hidden(rs(c.expected))}, last paid ${hidden(rs(c.last))}", valueColor = if (c.pct > 0) Expense.forTheme() else Income.forTheme())
        }
        if (candidates.isNotEmpty()) {
            Text("Repeats most months — add it under Recurring if it is a regular payment:", fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
            candidates.take(4).forEach { c ->
                MetricRow(c.merchant, hidden(rs(c.typical)), sub = "${c.months} of the last 6 months · last ${c.lastDate.format(dm)}" +
                    if (c.possibleDuplicate) " · charged twice in one month, check for a duplicate" else "")
            }
        }
    }
}

// ------------------------------------------------------------------ essential / discretionary

@Composable
fun ClassesCard(c: Analytics.SpendClasses, onClassify: () -> Unit) {
    SectionCard(title = "Essential vs discretionary") {
        val total = (c.essential + c.discretionary + c.unclassified).coerceAtLeast(1)
        MetricRow("Essential", hidden(rs(c.essential)), sub = "${Analytics.percent(c.essential, total)}% · needs such as rent, groceries, bills")
        MetricRow("Discretionary", hidden(rs(c.discretionary)), sub = "${Analytics.percent(c.discretionary, total)}% · wants you can adjust")
        if (c.unclassified > 0) MetricRow("Not classified yet", hidden(rs(c.unclassified)))
        TextButton(onClick = onClassify) { Text("Choose which categories are essential") }
    }
}

@Composable
fun ClassifyDialog(main: MainViewModel, classes: Map<String, String>, onDone: () -> Unit) {
    val cats by main.categories.collectAsState()
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = onDone,
        title = { Text("Essential or discretionary?") },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState())) {
                Text("Set it for a main category; its subcategories follow unless you set them too.", fontSize = 12.sp)
                cats.filter { it.kind == "EXPENSE" && it.parentId == null && !it.hidden }.forEach { cat ->
                    Text(cat.name, fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("ESSENTIAL" to "Essential", "DISCRETIONARY" to "Discretionary", null to "Not set").forEach { (v, l) ->
                            FilterChip(classes[cat.id] == v, { scope.launch { main.repo.setSpendClass(cat.id, v) } }, label = { Text(l) })
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDone) { Text("Done") } },
    )
}

// ------------------------------------------------------------------ data quality

@Composable
fun QualityCard(q: Analytics.Quality, lastSync: Long, lastBackup: Long, onReview: () -> Unit) {
    SectionCard(title = "Data quality") {
        val names = mapOf("SMS" to "Bank SMS", "NOTIFICATION" to "App alerts", "MANUAL" to "Typed in", "IMPORT" to "Statements", "SHARED" to "Shared text")
        Text(q.bySource.joinToString(" · ") { "${names[it.first] ?: it.first} ${it.second}" }, fontSize = 13.sp)
        val auto = q.confidence.high + q.confidence.check + q.confidence.low
        if (auto > 0) MetricRow("Automatic captures", "$auto", sub = "${q.confidence.high} sure (95%+) · ${q.confidence.check} to check · ${q.confidence.low} unsure")
        MetricRow("Waiting for you", "${q.pending + q.review + q.duplicates}", sub = "${q.pending} check · ${q.review} review · ${q.duplicates} possible duplicates")
        if (q.uncategorised > 0) MetricRow("Saved without a category", "${q.uncategorised}")
        if (q.unknownMerchant > 0) MetricRow("Saved without a merchant", "${q.unknownMerchant}")
        if (q.unmatchedRefunds > 0) MetricRow("Refunds not linked to a purchase", "${q.unmatchedRefunds}")
        if (q.missingAccount > 0) MetricRow("Saved without an account", "${q.missingAccount}")
        MetricRow("Last sync", if (lastSync > 0) com.prash.kosh.ui.components.formatDayTime(lastSync) else "Not set up")
        MetricRow("Last backup", if (lastBackup > 0) com.prash.kosh.ui.components.formatDayTime(lastBackup) else "None yet")
        if (q.pending + q.review + q.duplicates > 0) TextButton(onClick = onReview) { Text("Review now") }
    }
}

// ------------------------------------------------------------------ settings shared with the web app

@Composable
fun InsightSettingsDialog(main: MainViewModel, prefs: Map<String, String>, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var essential by remember { mutableStateOf(paiseText(Prefs.long(prefs, Prefs.ESSENTIAL_MONTHLY))) }
    var small by remember { mutableStateOf(paiseText(Prefs.smallTicket(prefs))) }
    var ns by remember { mutableStateOf(Prefs.nightStart(prefs).toString()) }
    var ne by remember { mutableStateOf(Prefs.nightEnd(prefs).toString()) }
    AlertDialog(
        onDismissRequest = onDone,
        title = { Text("Insight settings") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Shared with the web app through sync.", fontSize = 12.sp)
                Money2("Essential spending per month (₹)", essential) { essential = it }
                Text("Needed for the emergency-money part of the health score, together with an Emergency fund goal.", fontSize = 11.sp)
                Money2("Small purchase: under (₹)", small) { small = it }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(ns, { ns = it.filter(Char::isDigit).take(2) }, label = { Text("Night from (hour)") }, singleLine = true, modifier = Modifier.weight(1f),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    OutlinedTextField(ne, { ne = it.filter(Char::isDigit).take(2) }, label = { Text("until (hour)") }, singleLine = true, modifier = Modifier.weight(1f),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                scope.launch {
                    main.repo.setPref(Prefs.ESSENTIAL_MONTHLY, Money.parseToPaise(essential)?.toString())
                    main.repo.setPref(Prefs.SMALL_TICKET, Money.parseToPaise(small)?.toString())
                    main.repo.setPref(Prefs.NIGHT_START, ns.toIntOrNull()?.takeIf { it in 0..23 }?.toString())
                    main.repo.setPref(Prefs.NIGHT_END, ne.toIntOrNull()?.takeIf { it in 0..23 }?.toString())
                    onDone()
                }
            }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDone) { Text("Cancel") } },
    )
}

/** Goal projection lines for the Goals screen. */
@Composable
fun GoalProjection(g: Analytics.GoalReport) {
    Column(Modifier.padding(top = 4.dp)) {
        if (g.monthlyPace > 0) Text("Recent pace ${hidden(rs(g.monthlyPace))} a month" + (g.projectedDate?.let { " → reached around ${it.format(DateTimeFormatter.ofPattern("MMM yyyy"))}" } ?: ""), fontSize = 12.sp)
        else if (g.remaining > 0) Text("No money added in the last 3 months, so no completion date yet.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        g.onTrack?.let { Text(if (it) "On track for the target date" else "Behind the target date at this pace", fontSize = 12.sp, color = if (it) Income.forTheme() else Warning.forTheme()) }
        Spacer(Modifier.height(2.dp))
    }
}
