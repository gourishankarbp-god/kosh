package com.prash.kosh.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.data.ArchiveIndexEntity
import com.prash.kosh.data.CategoryEntity
import com.prash.kosh.data.SplitEntity
import com.prash.kosh.data.TransactionEntity
import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Analytics.DateRange
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.IST
import kotlinx.coroutines.flow.combine
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter

/** Period filters shared by Home and Insights (spec §4.2). The web app offers the same list. */
enum class PeriodPreset(val label: String) {
    THIS_MONTH("This month"), LAST_MONTH("Last month"), LAST_3("3 months"), LAST_6("6 months"), LAST_12("12 months"), FY("This FY"), CUSTOM("Custom");

    /** The period's dates. Multi-month presets end with the current month; FY is April–March. */
    fun range(today: LocalDate, custom: DateRange?): DateRange {
        val now = YearMonth.from(today)
        return when (this) {
            THIS_MONTH -> DateRange.month(now)
            LAST_MONTH -> DateRange.month(now.minusMonths(1))
            LAST_3 -> DateRange(now.minusMonths(2).atDay(1), now.atEndOfMonth())
            LAST_6 -> DateRange(now.minusMonths(5).atDay(1), now.atEndOfMonth())
            LAST_12 -> DateRange(now.minusMonths(11).atDay(1), now.atEndOfMonth())
            FY -> Analytics.fyRange(today)
            CUSTOM -> custom ?: DateRange.month(now)
        }
    }

    companion object { fun parse(s: String?) = entries.firstOrNull { it.name == s } ?: THIS_MONTH }
}

private val shortFmt = DateTimeFormatter.ofPattern("d MMM yyyy")
fun DateRange.label(): String = when {
    start.dayOfMonth == 1 && end == YearMonth.from(start).atEndOfMonth() -> YearMonth.from(start).format(DateTimeFormatter.ofPattern("MMMM yyyy"))
    else -> "${start.format(shortFmt)} – ${end.format(shortFmt)}"
}
fun DateRange.startMillis(): Long = start.atStartOfDay(IST).toInstant().toEpochMilli()
fun DateRange.endMillis(): Long = end.plusDays(1).atStartOfDay(IST).toInstant().toEpochMilli() - 1

/** Chips for the presets; "Custom" asks for two dates. */
@Composable
fun PeriodSelector(preset: PeriodPreset, custom: DateRange?, onChange: (PeriodPreset, DateRange?) -> Unit) {
    var picking by remember { mutableStateOf(false) }
    // A plain scrolling row (not lazy) so every chip exists for screen readers.
    androidx.compose.foundation.layout.Row(
        androidx.compose.ui.Modifier.horizontalScroll(androidx.compose.foundation.rememberScrollState()).padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        PeriodPreset.entries.forEach { p ->
            FilterChip(selected = p == preset, onClick = { if (p == PeriodPreset.CUSTOM) picking = true else onChange(p, custom) }, label = { Text(p.label) })
        }
    }
    if (picking) {
        val today = LocalDate.now(IST)
        var from by remember { mutableStateOf(custom?.start ?: YearMonth.from(today).atDay(1)) }
        var to by remember { mutableStateOf(custom?.end ?: today) }
        AlertDialog(
            onDismissRequest = { picking = false },
            title = { Text("Custom period") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    DateField("From", from, { it?.let { d -> from = d } })
                    DateField("To", to, { it?.let { d -> to = d } })
                    if (to.isBefore(from)) Text("The end date is before the start date.", fontSize = 12.sp)
                }
            },
            confirmButton = { TextButton(enabled = !to.isBefore(from), onClick = { onChange(PeriodPreset.CUSTOM, DateRange(from, to)); picking = false }) { Text("Apply") } },
            dismissButton = { TextButton(onClick = { picking = false }) { Text("Cancel") } },
        )
    }
}

/** What the analytics functions need for a window of time. */
data class AnalyticsInput(
    val txns: List<Analytics.Txn> = emptyList(),
    val cats: List<Analytics.Category> = emptyList(),
    val archives: List<Analytics.Archive> = emptyList(),
    val loaded: Boolean = false,
)

fun TransactionEntity.toAnalytics(splits: List<SplitEntity>) = Analytics.Txn(
    id.toString(), type, status, direction, amountPaise, dateMillis, categoryId, merchantName, accountId?.toString(), toAccountId?.toString(),
    splits.map { Analytics.Split(it.categoryId, it.amountPaise) },
)
fun CategoryEntity.toAnalytics() = Analytics.Category(id, parentId, isFixed)
fun ArchiveIndexEntity.toAnalytics() = Analytics.Archive(month, income, expense, refunds, invested)

/** Live transactions (with splits), categories and archive totals covering [window]. */
@Composable
fun rememberAnalyticsInput(main: MainViewModel, window: DateRange): AnalyticsInput {
    val db = main.repo.db
    val from = window.startMillis(); val to = window.endMillis()
    val flow = remember(from, to) {
        combine(
            db.transactions().observeBetween(from, to), db.extras().observeSplitsBetween(from, to),
            db.categories().observeAll(), db.extras().observeArchive(),
        ) { t, s, c, a ->
            val byTxn = s.groupBy { it.transactionId }
            AnalyticsInput(t.map { it.toAnalytics(byTxn[it.id].orEmpty()) }, c.map { it.toAnalytics() }, a.map { it.toAnalytics() }, true)
        }
    }
    return flow.collectAsState(initial = AnalyticsInput()).value
}

/** The window to load for a period and its comparison. */
fun windowFor(r: DateRange): DateRange = DateRange(Analytics.comparablePrevious(r).start, r.end)
