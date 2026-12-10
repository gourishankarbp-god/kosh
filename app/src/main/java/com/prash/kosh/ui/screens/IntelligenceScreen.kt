package com.prash.kosh.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.KoshApp
import com.prash.kosh.data.Prefs
import com.prash.kosh.engine.Agents
import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Analytics.DateRange
import com.prash.kosh.engine.Money
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.SectionCard
import com.prash.kosh.ui.components.formatDayTime
import com.prash.kosh.ui.components.hidden
import com.prash.kosh.ui.theme.Expense
import com.prash.kosh.ui.theme.Warning
import com.prash.kosh.ui.theme.forTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate
import java.time.YearMonth

private fun rs(p: Long) = Money.format(p, showPaise = false)

/** Everything the agents need for [range], gathered from the database (spec §7: local first). */
@Composable
fun rememberAgentInput(main: MainViewModel, range: DateRange, today: LocalDate): Agents.Input {
    val app = KoshApp.get(LocalContext.current)
    val db = main.repo.db
    val profiles = rememberProfiles(main)
    // 180 days before the period (anomaly baseline) and 6 months (repeating payments, average income).
    val from = minOf(range.start.minusDays(180), today.withDayOfMonth(1).minusMonths(5))
    val input = rememberAnalyticsInput(main, DateRange(from, maxOf(range.end, today)))
    val accounts by main.accounts.collectAsState()
    val flows by db.transactions().observeAccountFlows().collectAsState(initial = emptyList())
    val rules by db.recurring().observeAll().collectAsState(initial = emptyList())
    val goals by db.goals().observeActive().collectAsState(initial = emptyList())
    val contributions by db.goals().observeAllContributions().collectAsState(initial = emptyList())
    val budgetRows = rememberBudgetRows(main, YearMonth.from(today))
    val unknown by produceState(0) { value = withContext(Dispatchers.IO) { runCatching { app.ai.unknownMessages().size }.getOrDefault(0) } }
    val byAcct = flows.associateBy { it.accountId }
    val cards = accounts.filter { it.kind == "CARD" }.map { cardInput(it, balanceOf(it, byAcct[it.id]), profiles.cards[it.id]) }
    val avgIncome = (1..3).sumOf { Analytics.summary(input.txns, DateRange.month(YearMonth.from(today).minusMonths(it.toLong()))).income } / 3
    val sync = app.sync.state
    val days = { at: Long -> ((System.currentTimeMillis() - at) / 86_400_000L).toInt() }
    return Agents.Input(
        input.txns, input.cats, range, today, input.archives,
        budgetRows.map { Analytics.Budget(it.categoryId, it.availablePaise, it.spentPaise) }, cards,
        rules.map { Analytics.Rule(it.id.toString(), it.name, it.type, it.amountPaise, it.frequency, it.active, runCatching { LocalDate.parse(it.nextDueDate) }.getOrNull(), LocalDate.parse(it.startDate), it.merchantKey) },
        avgIncome,
        goals.map { g -> Agents.Goal(g.name, g.targetPaise, g.targetDate?.let(LocalDate::parse), contributions.filter { it.goalId == g.id }.map { Analytics.Contribution(it.amountPaise, it.dateMillis) }) },
        unknown, if (sync.enabled && sync.lastSyncAt > 0) days(sync.lastSyncAt) else null, app.settings.lastBackupAt.takeIf { it > 0 }?.let(days),
        Prefs.smallTicket(profiles.prefs),
    )
}

val AGENT_NAMES = mapOf("TRANSACTIONS" to "Transactions", "SPENDING" to "Spending", "BUDGET" to "Budgets", "SUBSCRIPTIONS" to "Subscriptions",
    "SAVINGS" to "Savings coach", "CARDS" to "Credit cards", "ANOMALY" to "Unusual activity", "QUALITY" to "Data quality")

/** A finding in words: title, the evidence, and where to act (route, or "txn:<id>"). Never says "fraud". */
data class Described(val title: String, val detail: String, val open: String?)

fun describe(f: Agents.Finding, names: (String) -> String, account: (String) -> String, rule: (String) -> String, txnMerchant: (String) -> String?, small: Long): Described {
    val v = f.values; val r = f.ref ?: ""
    return when (f.kind) {
        "REVIEW_WAITING" -> Described("${v[0]} transaction${if (v[0] == 1L) "" else "s"} need your review", "Worth ${rs(v[1])}. They are not counted until you approve them.", "review")
        "UNKNOWN_MESSAGES" -> Described("${v[0]} skipped message${if (v[0] == 1L) "" else "s"} mention an amount", "Below, AI can read them with identifiers masked; anything found waits in Review.", null)
        "CATEGORY_UP" -> Described("${names(r)} spending is up ${v[2]}%", "${rs(v[1])} → ${rs(v[0])}, compared with the same days of the previous period.", "insights")
        "SMALL_TICKET_UP" -> Described("Small purchases (under ${rs(small)}) are up ${v[2]}%", "${rs(v[1])} → ${rs(v[0])}.", "insights")
        "MERCHANT_CONCENTRATION" -> Described("Three merchants take ${v[0]}% of spending", "Led by $r.", "insights")
        "OVERRUN_LIKELY" -> Described("Budgets may run over this month", "At this pace about ${rs(v[0])} against ${rs(v[1])} (an estimate).", "budgets")
        "OVER" -> Described("${names(r)} is over budget", "${rs(v[0])} spent of ${rs(v[1])}.", "budgets")
        "APPROACHING" -> Described("${names(r)} budget is ${v[0]}% used", "${rs(v[1])} left this month.", "budgets")
        "SAFE_DAILY" -> Described("Safe to spend ${rs(v[0])} a day", "Across your budgets, for the ${v[1]} days left (today included).", "budgets")
        "AMOUNT_CHANGED" -> Described("${rule(r)} changed by ${if (v[2] > 0) "+" else ""}${v[2]}%", "Set at ${rs(v[0])}, last paid ${rs(v[1])}. Update the recurring payment if this is the new price.", "upcoming")
        "POSSIBLE_DUPLICATE" -> Described("$r charged twice this month", "Usually about ${rs(v[0])} a month — check it is not a duplicate.", "txns")
        "NEW_RECURRING" -> Described("$r repeats most months", "About ${rs(v[0])} in ${v[1]} of the last 6 months. Add it as a recurring payment to plan for it.", "upcoming")
        "BURDEN_HIGH" -> Described("Recurring payments take ${v[0]}% of income", "${rs(v[1])} a month is already committed.", "upcoming")
        "NEGATIVE_SAVINGS" -> Described("Spending is more than income so far", "Short by ${rs(-v[0])} this period (income ${rs(v[1])}).", "insights")
        "RATE_UP" -> Described("Savings rate improved: ${v[1]}% → ${v[0]}%", "Compared with the same days of the previous period.", "insights")
        "RATE_DOWN" -> Described("Savings rate fell: ${v[1]}% → ${v[0]}%", "Compared with the same days of the previous period.", "insights")
        "GOAL_BEHIND" -> Described("$r is behind its date", "Needs ${rs(v[0])} a month; recent pace ${rs(v[1])}. ${rs(v[2])} still to go.", "goals")
        "DUE_SOON" -> Described("${account(r)} bill due ${if (v[1] == 0L) "today" else "in ${v[1]} day${if (v[1] == 1L) "" else "s"}"}", "Total due ${rs(v[0])}. Paying the full amount avoids interest.", "accounts")
        "HIGH_UTILISATION" -> Described("${account(r)} is using ${v[0]}% of its limit", "${rs(v[1])} owed.", "accounts")
        "FEES" -> Described("${account(r)}: fees or interest charged", "${rs(v[0] + v[1])} this period.", "accounts")
        "NO_LIMIT" -> Described("Add ${account(r)}'s credit limit", "Needed to show how much of the limit you use.", "accounts")
        "UNUSUAL_AMOUNT" -> Described("Unusual payment: ${rs(v[0])}${txnMerchant(r)?.let { " at $it" } ?: ""}",
            "About ${v[0] / maxOf(1, v[1])}× the usual ${rs(v[1])} there (last ${v[2]} days). Not necessarily wrong — worth a look.", "txn:$r")
        "NEW_MERCHANT_LARGE" -> Described("Large first payment: ${rs(v[0])}${txnMerchant(r)?.let { " to $it" } ?: ""}", "Not seen in the last 180 days. Worth a look.", "txn:$r")
        "UNCATEGORISED" -> Described("${v[0]} saved transaction${if (v[0] == 1L) " has" else "s have"} no category", "Categorising them makes insights more accurate.", "txns")
        "UNMATCHED_REFUNDS" -> Described("${v[0]} refund${if (v[0] == 1L) " is" else "s are"} not linked to a purchase", "Linking avoids counting them twice.", "txns")
        "SYNC_STALE" -> Described("Last synced ${v[0]} days ago", "The web app may be behind.", "sync")
        "NO_BACKUP" -> Described("No backup yet", "Set up an encrypted backup so nothing is lost if the phone is.", "backup")
        "BACKUP_STALE" -> Described("Last backup ${v[0]} days ago", "Back up again to keep a recent copy.", "backup")
        else -> Described(f.kind, v.joinToString(), null)
    }
}

/** Kosh Intelligence (spec §4.6, §7): ranked agent findings with evidence, plus an optional briefing worded by the on-device model. */
@Composable
fun IntelligenceSection(main: MainViewModel, onOpen: (String) -> Unit, onOpenTxn: (Long) -> Unit, onLines: (List<String>) -> Unit = {}) {
    val app = KoshApp.get(LocalContext.current)
    val today = LocalDate.now(com.prash.kosh.ui.components.IST)
    var preset by remember { mutableStateOf(PeriodPreset.THIS_MONTH) }
    var custom by remember { mutableStateOf<DateRange?>(null) }
    val range = preset.range(today, custom)
    val input = rememberAgentInput(main, range, today)
    val findings = remember(input) { Agents.run(input) }
    val cats by main.categoriesById.collectAsState()
    val accounts by main.accounts.collectAsState()
    val rules by main.repo.db.recurring().observeAll().collectAsState(initial = emptyList())
    val merchants = input.txns.associate { it.id to it.merchant }
    val small = input.smallTicketPaise
    val described = findings.map { it to describe(it, { id -> cats[id]?.name ?: id }, { id -> accounts.firstOrNull { a -> a.id.toString() == id }?.name ?: "Card" },
        { id -> rules.firstOrNull { x -> x.id.toString() == id }?.name ?: "A payment" }, { id -> merchants[id] }, small) }
    val key = Agents.findingsKey(range, findings)
    androidx.compose.runtime.LaunchedEffect(key) { onLines(findingLines(described.map { it.second })) }
    var briefing by remember(key) { mutableStateOf(app.ai.cachedBriefing(key)) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var showAll by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    SectionCard(title = "Kosh Intelligence") {
        PeriodSelector(preset, custom) { p, c -> preset = p; custom = c }
        Text("${range.label()} · ${findings.size} finding${if (findings.size == 1) "" else "s"} from 8 checks run on this phone", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (findings.isEmpty()) Text("Nothing needs attention. Everything checked is in order.", Modifier.padding(top = 8.dp))
        (if (showAll) described else described.take(6)).forEach { (f, d) ->
            Column(Modifier.padding(top = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val (label, color) = when (f.severity) { 3 -> "Act now" to Expense.forTheme(); 2 -> "Worth a look" to Warning.forTheme(); else -> "Good to know" to MaterialTheme.colorScheme.primary }
                    Text(label, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = color,
                        modifier = Modifier.background(color.copy(alpha = 0.12f), RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
                    Text(AGENT_NAMES[f.agent] ?: f.agent, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(hiddenText(d.title), fontWeight = FontWeight.Medium, modifier = Modifier.padding(top = 2.dp))
                Text(hiddenText(d.detail), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                d.open?.let { o -> TextButton(onClick = { if (o.startsWith("txn:")) o.removePrefix("txn:").toLongOrNull()?.let(onOpenTxn) else onOpen(o) }, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) { Text("Open") } }
            }
        }
        if (described.size > 6) TextButton(onClick = { showAll = !showAll }) { Text(if (showAll) "Show fewer" else "Show all ${described.size}") }
        Text("Figures are calculated on this phone from saved transactions; items waiting for review are not counted. Kosh never changes your records on its own.",
            fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
        if (findings.isNotEmpty()) {
            briefing?.let { (text, at) ->
                Text("Briefing", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 12.dp))
                Text(hiddenText(text), fontSize = 14.sp)
                Text("Worded on this phone from the findings above · ${formatDayTime(at)}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (briefing == null) {
                if (app.ai.modelReady) Button(enabled = !busy, modifier = Modifier.padding(top = 8.dp), onClick = {
                    scope.launch {
                        busy = true; error = null
                        try { briefing = withContext(Dispatchers.IO) { app.ai.briefing(key, range.label(), described.take(8).map { "${it.second.title}. ${it.second.detail}" }) } }
                        catch (e: Exception) { error = e.message }
                        busy = false
                    }
                }) { Text(if (busy) "Writing…" else "Brief me") }
                else OutlinedButton(onClick = {}, enabled = false, modifier = Modifier.padding(top = 8.dp)) { Text("Start the on-device model below for a written briefing") }
            }
            error?.let { Text(it, fontSize = 12.sp, color = Expense.forTheme()) }
        }
    }
}

/** Hides ₹ amounts inside a sentence while the privacy toggle is on. */
@Composable
fun hiddenText(s: String): String = if (com.prash.kosh.ui.components.LocalHideAmounts.current) s.replace(Regex("""-?₹[\d,]+(\.\d+)?"""), "₹ ••••") else s

/** One-line local findings for the Q&A agent's context. */
fun findingLines(described: List<Described>) = described.take(10).map { "${it.title}. ${it.detail}" }

// ------------------------------------------------------------------ Financial Report Agent (spec §7.2)

/** Weekly / monthly / financial-year report with comparison, data coverage and a plain-text share. */
@Composable
fun SummaryReportCard(main: MainViewModel) {
    val ctx = LocalContext.current
    val today = LocalDate.now(com.prash.kosh.ui.components.IST)
    var kind by remember { mutableStateOf(Agents.ReportKind.LAST_MONTH) }
    val range = Agents.reportRange(kind, today)
    val prev = Analytics.comparablePrevious(range)
    val input = rememberAnalyticsInput(main, DateRange(minOf(prev.start, today.withDayOfMonth(1).minusMonths(5)), maxOf(range.end, today)))
    val rules by main.repo.db.recurring().observeAll().collectAsState(initial = emptyList())
    val cats by main.categoriesById.collectAsState()
    val ruleInputs = rules.map { Analytics.Rule(it.id.toString(), it.name, it.type, it.amountPaise, it.frequency, it.active, null, LocalDate.parse(it.startDate), it.merchantKey) }
    val avgIncome = (1..3).sumOf { Analytics.summary(input.txns, DateRange.month(YearMonth.from(today).minusMonths(it.toLong()))).income } / 3
    val r = Agents.buildReport(input.txns, input.cats, range, today, input.archives, ruleInputs, avgIncome)
    val text = reportText(r, kind.label) { cats[it]?.name ?: it }
    SectionCard(title = "Summary report") {
        androidx.compose.foundation.layout.Row(androidx.compose.ui.Modifier.horizontalScroll(androidx.compose.foundation.rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Agents.ReportKind.entries.forEach { k -> androidx.compose.material3.FilterChip(k == kind, { kind = k }, label = { Text(k.label) }) }
        }
        Text(hiddenText(text), fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp))
        OutlinedButton(modifier = Modifier.padding(top = 8.dp), onClick = {
            val send = android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT, text)
            ctx.startActivity(android.content.Intent.createChooser(send, "Share report"))
        }) { Text("Share") }
    }
}

/** Plain-text report (also what Share sends). Every figure comes from Agents.buildReport. */
fun reportText(r: Agents.Report, label: String, name: (String) -> String): String = buildString {
    val s = r.summary
    fun ch(v: Int?, goodUp: Boolean = true) = v?.let { " (${if (it > 0) "▲" else if (it < 0) "▼" else "•"} ${kotlin.math.abs(it)}%${if (it != 0) if ((it > 0) == goodUp) ", better" else ", worse" else ""})" } ?: ""
    appendLine("Kosh report · $label · ${r.range.label()}${if (r.complete) "" else " (so far: ${r.daysCovered} days)"}")
    appendLine("Compared with ${r.previous.label()}.")
    appendLine()
    appendLine("Income ${rs(s.income)}${ch(r.incomeChange)}")
    appendLine("Spent ${rs(s.netExpense)} after ${rs(s.refunds)} refunds${ch(r.expenseChange, goodUp = false)}")
    appendLine("Saved ${rs(s.netSavings)}" + (s.savingsRate?.let { " · savings rate $it%" + (r.savingsRateChange?.let { d -> " (${if (d >= 0) "+" else ""}$d pts)" } ?: "") } ?: ""))
    appendLine("Invested & premiums ${rs(s.invested)} · transfers between own accounts ${rs(s.transfers)} (not spending)")
    appendLine("Recurring commitments ${rs(r.recurringMonthly)} a month")
    if (r.categories.isNotEmpty()) {
        appendLine(); appendLine("Where the money went:")
        r.categories.forEach { c -> appendLine("• ${name(c.categoryId)} ${rs(c.amount)}" + (c.change?.let { " (${if (it > 0) "+" else ""}$it%)" } ?: if (c.previous == 0L) " (new)" else "")) }
    }
    if (r.topMerchants.isNotEmpty()) appendLine("Top merchants: " + r.topMerchants.joinToString(", ") { "${it.first} ${rs(it.second)}" })
    appendLine(); append("Coverage: ")
    val notes = listOfNotNull(
        if (r.coverage.archivedMonths > 0) "${r.coverage.archivedMonths} archived month(s) as totals only" else null,
        if (r.coverage.pendingCount > 0) "${r.coverage.pendingCount} item(s) worth ${rs(r.coverage.pendingAmount)} still waiting for review, not counted" else null,
        if (r.coverage.uncategorised > 0) "${r.coverage.uncategorised} saved item(s) without a category" else null,
    )
    append(if (notes.isEmpty()) "all saved transactions in the period are included." else notes.joinToString("; ") + ".")
}
