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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.KoshApp
import com.prash.kosh.data.CategoryEntity
import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Analytics.DateRange
import com.prash.kosh.engine.Money
import com.prash.kosh.ui.DashboardViewModel
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.AnimatedAmount
import com.prash.kosh.ui.components.DonutChart
import com.prash.kosh.ui.components.EmptyState
import com.prash.kosh.ui.components.IST
import com.prash.kosh.ui.components.KpiTile
import com.prash.kosh.ui.components.MetricRow
import com.prash.kosh.ui.components.MonthlyBars
import com.prash.kosh.ui.components.Progress
import com.prash.kosh.ui.components.SectionCard
import com.prash.kosh.ui.components.TxnRow
import com.prash.kosh.ui.components.hidden
import com.prash.kosh.ui.components.pressFeedback
import com.prash.kosh.ui.theme.ChartPalette
import com.prash.kosh.ui.theme.Expense
import com.prash.kosh.ui.theme.Income
import com.prash.kosh.ui.theme.Invest
import com.prash.kosh.ui.theme.forTheme
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.YearMonth
import java.time.format.DateTimeFormatter

private fun rs(p: Long) = Money.format(p, showPaise = false)

/**
 * Kosh Home (spec §4.2): the financial picture first — available money, income, spending, savings, budget position,
 * what is due, one or two evidence-backed findings, recent activity and goals. Every card opens its details.
 */
@Composable
fun DashboardScreen(main: MainViewModel, vm: DashboardViewModel, onOpenTxn: (Long) -> Unit, onOpenReview: () -> Unit, onOpen: (String) -> Unit = {}) {
    val app = KoshApp.get(LocalContext.current)
    val s by vm.state.collectAsState()
    val cats by main.categoriesById.collectAsState()
    val pending by main.reviewCount.collectAsState()
    val name by app.userName
    val hide by app.privacy
    var now by remember { mutableStateOf(LocalDateTime.now(IST)) }
    LaunchedEffect(Unit) { while (true) { kotlinx.coroutines.delay(60_000); now = LocalDateTime.now(IST) } }
    val today = now.toLocalDate()

    var preset by remember { mutableStateOf(PeriodPreset.parse(app.settings.homePeriod)) }
    var custom by remember { mutableStateOf<DateRange?>(null) }
    val range = preset.range(today, custom)
    // Compare only days that have happened, with the same days of the previous period.
    val cut = DateRange(range.start, if (today.isBefore(range.end)) today else range.end)
    val prevRange = Analytics.comparablePrevious(cut)
    val input = rememberAnalyticsInput(main, DateRange(prevRange.start, range.end))
    val sum = Analytics.summary(input.txns, range, input.archives)
    val sumCut = Analytics.summary(input.txns, cut, input.archives)
    val prev = Analytics.summary(input.txns, prevRange, input.archives)
    val top = Analytics.byTopCategory(input.txns, input.cats, range)
    var layout by remember { mutableStateOf(com.prash.kosh.engine.HomeLayout.parse(app.settings.homeLayout, HOME_WIDGETS.map { it.first })) }
    var arranging by remember { mutableStateOf(false) }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(com.prash.kosh.engine.Metrics.greeting(now.toLocalTime()) + if (name.isNotBlank()) ", $name" else "",
                        style = MaterialTheme.typography.headlineSmall)
                    Text(now.format(DateTimeFormatter.ofPattern("EEEE, d MMMM")), style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                IconButton(onClick = { app.setPrivacy(!hide) }) {
                    Icon(if (hide) Icons.Default.VisibilityOff else Icons.Default.Visibility, if (hide) "Show amounts" else "Hide amounts")
                }
                IconButton(onClick = { onOpen("more") }) { Icon(Icons.Default.Menu, "More: plan, rules and settings") }
            }
        }
        item {
            PeriodSelector(preset, custom) { p, c -> preset = p; custom = c; app.settings.homePeriod = p.name }
            Text(range.label() + if (sum.archivedMonths > 0) " · includes ${sum.archivedMonths} archived month(s), totals only" else "",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (pending > 0) item {
            val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
            Card(
                Modifier.fillMaxWidth().pressFeedback(onOpenReview),
                colors = CardDefaults.cardColors(containerColor = if (dark) Color(0xFF4A3A12) else Color(0xFFFFF4DE)),
            ) {
                Text("$pending transaction${if (pending == 1) "" else "s"} waiting for your review",
                    Modifier.padding(16.dp), color = if (dark) Color(0xFFFFDDA0) else Color(0xFF7A4E00), fontWeight = FontWeight.Medium)
            }
        }
        layout.filter { it.visible }.forEach { w ->
            item(key = w.id) {
                when (w.id) {
                    "liquidity" -> {
                        LiquidityCard(main) { onOpen("accounts") }
                    }
                    "kpis" -> {
                    val incChange = Analytics.changePercent(sumCut.income, prev.income)
                    val expChange = Analytics.changePercent(sumCut.netExpense, prev.netExpense)
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            KpiTile("Income", rs(sum.income), Modifier.weight(1f), valueColor = Income.forTheme(), change = incChange, onClick = { onOpen("insights") })
                            KpiTile("Expenses", rs(sum.netExpense), Modifier.weight(1f), valueColor = Expense.forTheme(), change = expChange, goodWhenUp = false,
                                sub = if (sum.refunds > 0) "after ${hidden(rs(sum.refunds))} refunds" else null, onClick = { onOpen("insights") })
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            KpiTile("Net savings", rs(sum.netSavings), Modifier.weight(1f),
                                sub = sum.savingsRate?.let { r -> "$r% savings rate" + (prev.savingsRate?.let { p -> sumCut.savingsRate?.let { c -> " · ${pts(c - p)}" } } ?: "") }
                                    ?: "No income in this period", onClick = { onOpen("insights") })
                            KpiTile("Invested & premiums", rs(sum.invested), Modifier.weight(1f), valueColor = Invest.forTheme(), sub = "Not counted as spending",
                                onClick = { onOpen("investments") })
                        }
                    }
                    }
                    "health" -> {
                    val vol = Analytics.behaviour(input.txns, input.cats, range, today).volatility
                    HealthSummaryCard(rememberHealth(main, sum.savingsRate, vol, today)) { onOpen("insights") }
                    }
                    "budgets" -> {
                        BudgetWidget(main, today) { onOpen("budgets") }
                    }
                    "upcoming" -> {
                        UpcomingWidget(main, today) { onOpen("upcoming") }
                    }
                    "findings" -> {
                    val f = Analytics.findings(input.txns, input.cats, range, today)
                    if (f.isNotEmpty()) InsightCard(f, cats, range) { onOpen("insights") }
                    }
                    "categories" -> {
                    SectionCard(Modifier.clickable { onOpen("insights") }, title = "Where the money went") {
                        if (top.isEmpty()) EmptyState("No expenses in this period")
                        else {
                            val slices = top.take(6).map { (cats[it.first]?.name ?: it.first) to it.second } +
                                top.drop(6).sumOf { it.second }.let { if (it > 0) listOf("Everything else" to it) else emptyList() }
                            DonutChart(slices, ChartPalette, Money.compact(sum.grossExpense))
                            Text("Before refunds. Tap for detailed insights.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
                        }
                    }
                    }
                    "trend" -> {
                        SectionCard(title = "Income vs expenses · last 6 months") { MonthlyBars(s.trend) }
                    }
                    "recent" -> {
                    SectionCard(title = "Recent") {
                        if (s.recent.isEmpty()) EmptyState("Nothing yet. Turn on SMS capture in More › Capture & import, or add one with +.")
                        s.recent.forEachIndexed { i, t ->
                            if (i > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            TxnRow(t, cats) { onOpenTxn(t.id) }
                        }
                        TextButton(onClick = { onOpen("txns") }) { Text("All activity") }
                    }
                    }
                    "goals" -> {
                        GoalsWidget(main) { onOpen("goals") }
                    }
                    "loans" -> LoansSummaryCard(main) { onOpen("loans") }
                    "runway" -> RunwayCard(main)
                }
            }
        }
        item {
            TextButton(onClick = { arranging = true }, modifier = Modifier.fillMaxWidth()) { Text("Arrange Home") }
        }
        item { Spacer(Modifier.height(72.dp)) }
    }
    if (arranging) ArrangeHomeDialog(layout, onChange = { layout = it; app.settings.homeLayout = com.prash.kosh.engine.HomeLayout.serialize(it) }) { arranging = false }
}

/** Home widgets that can be moved or hidden (id, name shown in "Arrange Home"). Same ids as the web where both have them. */
val HOME_WIDGETS = listOf(
    "liquidity" to "Available money", "kpis" to "Income, expenses and savings", "health" to "Financial health", "budgets" to "Budgets",
    "upcoming" to "Coming up", "findings" to "Worth knowing", "categories" to "Where the money went", "trend" to "Income vs expenses",
    "recent" to "Recent", "goals" to "Goals", "loans" to "Lent & borrowed", "runway" to "Runway",
)

/** Reorder (up/down) and show/hide Home widgets; saved on this phone only. */
@Composable
fun ArrangeHomeDialog(layout: List<com.prash.kosh.engine.HomeLayout.Item>, onChange: (List<com.prash.kosh.engine.HomeLayout.Item>) -> Unit, onDone: () -> Unit) {
    val names = HOME_WIDGETS.toMap()
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDone,
        title = { Text("Arrange Home") },
        text = {
            LazyColumn {
                itemsIndexed(layout, key = { _, w -> w.id }) { i, w ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        androidx.compose.material3.Switch(w.visible, { onChange(com.prash.kosh.engine.HomeLayout.toggle(layout, w.id)) },
                            modifier = Modifier.semantics { contentDescription = "Show ${names[w.id]}" })
                        Text(names[w.id] ?: w.id, Modifier.weight(1f).padding(start = 8.dp), fontSize = 14.sp,
                            color = if (w.visible) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
                        IconButton(onClick = { onChange(com.prash.kosh.engine.HomeLayout.move(layout, i, -1)) }, enabled = i > 0) {
                            Icon(Icons.Default.KeyboardArrowUp, "Move ${names[w.id]} up") }
                        IconButton(onClick = { onChange(com.prash.kosh.engine.HomeLayout.move(layout, i, 1)) }, enabled = i < layout.lastIndex) {
                            Icon(Icons.Default.KeyboardArrowDown, "Move ${names[w.id]} down") }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDone) { Text("Done") } },
        dismissButton = { TextButton(onClick = { onChange(com.prash.kosh.engine.HomeLayout.parse("", HOME_WIDGETS.map { it.first })) }) { Text("Reset") } },
    )
}

private fun pts(d: Int) = when { d > 0 -> "▲ $d pts"; d < 0 -> "▼ ${-d} pts"; else -> "same as before" }

/** Available money (banks + wallets + cash) with card dues shown apart, never subtracted. */
@Composable
private fun LiquidityCard(main: MainViewModel, onClick: () -> Unit) {
    val accounts by main.accounts.collectAsState()
    val flows by main.repo.db.transactions().observeAccountFlows().collectAsState(initial = emptyList())
    val m = moneySummary(accounts, flows)
    Card(
        Modifier.fillMaxWidth().pressFeedback(onClick),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary),
    ) {
        Column(Modifier.padding(18.dp)) {
            Text("Available money", style = MaterialTheme.typography.labelLarge)
            AnimatedAmount(rs(m.available), MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold), MaterialTheme.colorScheme.onPrimary)
            Spacer(Modifier.height(6.dp))
            Text("Banks ${hidden(rs(m.bankTotal - m.wallet))} · Cash ${hidden(rs(m.cash))}" + if (m.wallet != 0L) " · Wallets ${hidden(rs(m.wallet))}" else "",
                fontSize = 13.sp)
            if (m.cardOutstanding != 0L) Text("Credit cards owed ${hidden(rs(m.cardOutstanding))} (shown separately)", fontSize = 13.sp)
        }
    }
}

/** This month's budgets: utilisation, what is left, safe daily spend and warnings (spec §3.3). */
@Composable
private fun BudgetWidget(main: MainViewModel, today: LocalDate, onClick: () -> Unit) {
    val month = YearMonth.from(today)
    val rows = rememberBudgetRows(main, month)
    val cats by main.categoriesById.collectAsState()
    SectionCard(Modifier.clickable(onClick = onClick), title = "Budgets · ${month.format(DateTimeFormatter.ofPattern("MMMM"))}") {
        if (rows.isEmpty()) { Text("No budgets yet. Tap to set a monthly limit per category.", fontSize = 13.sp); return@SectionCard }
        val b = Analytics.budgetSummary(rows.map { Analytics.Budget(it.categoryId, it.availablePaise, it.spentPaise) }, DateRange.month(month), today)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${hidden(rs(b.spent))} of ${hidden(rs(b.available))}", Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
            Text("${b.utilisation ?: 0}% used", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Progress(b.utilisation ?: 0, Modifier.padding(vertical = 8.dp))
        if (b.remaining >= 0) MetricRow("Left to spend", hidden(rs(b.remaining)))
        else MetricRow("Over budget by", hidden(rs(-b.remaining)), valueColor = Expense.forTheme())
        b.safeDaily?.let { MetricRow("Safe to spend per day", hidden(rs(it)), sub = "for the ${b.daysLeft} day${if (b.daysLeft == 1) "" else "s"} left, today included") }
        b.projected?.let { p ->
            MetricRow("At this pace by month-end", hidden(rs(p)), sub = "Estimate from spending so far",
                valueColor = if (b.overrunLikely) Expense.forTheme() else MaterialTheme.colorScheme.onSurface)
        }
        if (b.over.isNotEmpty()) Text("Over: " + b.over.joinToString { cats[it]?.name ?: it }, fontSize = 12.sp, color = Expense.forTheme())
        if (b.approaching.isNotEmpty()) Text("Nearly used up (80%+): " + b.approaching.joinToString { cats[it]?.name ?: it }, fontSize = 12.sp,
            color = com.prash.kosh.ui.theme.Warning.forTheme())
    }
}

/** Bills, subscriptions, premiums and instalments in the next 14 days. */
@Composable
private fun UpcomingWidget(main: MainViewModel, today: LocalDate, onClick: () -> Unit) {
    val due = rememberUpcoming(main, 14)
    SectionCard(Modifier.clickable(onClick = onClick), title = "Coming up · next 14 days") {
        if (due.isEmpty()) { Text("Nothing due. Add recurring payments under More › Recurring & upcoming.", fontSize = 13.sp); return@SectionCard }
        due.take(4).forEach { d ->
            MetricRow(d.name, (if (d.isIncome) "+" else "") + hidden(rs(d.amountPaise)), sub = dueLabel(d.dueDate, today),
                valueColor = if (d.dueDate.isBefore(today)) Expense.forTheme() else MaterialTheme.colorScheme.onSurface)
        }
        val total = due.filter { !it.isIncome }.sumOf { it.amountPaise }
        if (due.size > 4) Text("+${due.size - 4} more", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text("Total going out: ${hidden(rs(total))}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
    }
}

/** Findings calculated on the phone from posted transactions, with the figures behind them. */
@Composable
private fun InsightCard(f: List<Analytics.Finding>, cats: Map<String, CategoryEntity>, range: DateRange, onClick: () -> Unit) {
    SectionCard(Modifier.clickable(onClick = onClick), title = "Worth knowing") {
        f.forEach { x ->
            val text = when (x) {
                is Analytics.Finding.CategoryUp -> "${cats[x.categoryId]?.name ?: x.categoryId} spending is up ${x.pct}%: ${hidden(rs(x.prev))} → ${hidden(rs(x.cur))}, compared with the same days of the previous period."
                is Analytics.Finding.SavingsRate -> if (x.cur > x.prev) "Your savings rate improved from ${x.prev}% to ${x.cur}%." else "Your savings rate fell from ${x.prev}% to ${x.cur}%."
                is Analytics.Finding.SmallTicketUp -> "Small purchases under ₹200 add up to ${hidden(rs(x.cur))}, ${x.pct}% more than before (${hidden(rs(x.prev))})."
            }
            Text("• $text", fontSize = 14.sp, modifier = Modifier.padding(vertical = 3.dp))
        }
        Text("Calculated on this phone from saved transactions (${range.label()}). Items waiting for review are not counted.",
            fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
    }
}

/** Progress towards active savings goals. */
@Composable
private fun GoalsWidget(main: MainViewModel, onClick: () -> Unit) {
    val goals by main.repo.db.goals().observeActive().collectAsState(initial = emptyList())
    val totals by main.repo.db.goals().observeTotals().collectAsState(initial = emptyList())
    if (goals.isEmpty()) return
    val byGoal = totals.associateBy { it.investmentId }
    SectionCard(Modifier.clickable(onClick = onClick), title = "Goals") {
        goals.take(3).forEach { g ->
            val saved = byGoal[g.id]?.let { it.contributed - it.withdrawn } ?: 0L
            val pct = Analytics.percent(saved, g.targetPaise) ?: 0
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(g.name, Modifier.weight(1f), fontWeight = FontWeight.Medium)
                Text("${hidden(rs(saved))} of ${hidden(rs(g.targetPaise))} · $pct%", fontSize = 13.sp)
            }
            Progress(pct, Modifier.padding(top = 4.dp, bottom = 10.dp), color = Income.forTheme())
        }
    }
}
