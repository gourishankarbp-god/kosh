package com.prash.kosh.ui.screens

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Analytics.DateRange
import com.prash.kosh.engine.Money
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.SectionCard
import com.prash.kosh.ui.components.hidden
import com.prash.kosh.ui.components.standardSpec
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter

/** Intensity colours for heatmap levels 1–4 (level 0 = no spending). */
@Composable
private fun heatColor(level: Int): Color = when (level) {
    0 -> MaterialTheme.colorScheme.surfaceVariant
    else -> MaterialTheme.colorScheme.primary.copy(alpha = listOf(0.25f, 0.45f, 0.7f, 1f)[level - 1])
}

/**
 * Spending heatmap (1.5.0): one month as a Monday-first calendar, each day coloured by its POSTED spending
 * (Analytics.spendHeatmap, same rules as the web). Tap a day to list the expenses behind it.
 */
@Composable
fun SpendHeatmapCard(main: MainViewModel, initialMonth: YearMonth, today: LocalDate, categoryName: (String) -> String, onOpenTxn: ((Long) -> Unit)?) {
    var month by remember(initialMonth) { mutableStateOf(initialMonth) }
    var selected by remember(month) { mutableStateOf<LocalDate?>(null) }
    val range = DateRange.month(month)
    val input = rememberAnalyticsInput(main, range)
    val h = Analytics.spendHeatmap(input.txns, range, today)
    val dayFmt = DateTimeFormatter.ofPattern("d MMM")
    SectionCard(title = "Spending calendar", modifier = Modifier.animateContentSize(standardSpec())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = { month = month.minusMonths(1) }) { Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, "Previous month") }
            Text(month.format(DateTimeFormatter.ofPattern("MMMM yyyy")), Modifier.weight(1f), fontWeight = FontWeight.Medium)
            IconButton(onClick = { month = month.plusMonths(1) }, enabled = month < YearMonth.from(today)) { Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, "Next month") }
        }
        Row(Modifier.fillMaxWidth()) {
            listOf("M", "T", "W", "T", "F", "S", "S").forEach { Text(it, Modifier.weight(1f), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center) }
        }
        val cells: List<Analytics.HeatDay?> = List(h.leadingBlanks) { null } + h.days
        cells.chunked(7).forEach { week ->
            Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (i in 0 until 7) {
                    val d = week.getOrNull(i)
                    Box(Modifier.weight(1f).aspectRatio(1f), contentAlignment = Alignment.Center) {
                        if (d != null) {
                            val desc = "${d.date.format(dayFmt)}: " + if (d.future) "not yet" else if (d.count == 0) "no spending" else "${hidden(Money.format(d.amountPaise, showPaise = false))}, ${d.count} payment${if (d.count == 1) "" else "s"}"
                            val shape = RoundedCornerShape(6.dp)
                            Box(Modifier.fillMaxWidth().aspectRatio(1f)
                                .background(if (d.future) Color.Transparent else heatColor(d.level), shape)
                                .then(if (d.date == selected) Modifier.border(2.dp, MaterialTheme.colorScheme.onSurface, shape) else if (d.future) Modifier.border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape) else Modifier)
                                .clickable(enabled = !d.future) { selected = if (selected == d.date) null else d.date }
                                .semantics { contentDescription = desc },
                                contentAlignment = Alignment.Center) {
                                Text("${d.date.dayOfMonth}", fontSize = 11.sp, color = if (d.level >= 3) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface)
                            }
                        }
                    }
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 6.dp)) {
            Text("Less ", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            (0..4).forEach { Box(Modifier.padding(horizontal = 2.dp).size(12.dp).background(heatColor(it), RoundedCornerShape(3.dp))) }
            Text(" More", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text("${hidden(Money.format(h.total, showPaise = false))} on ${h.spendDays} day${if (h.spendDays == 1) "" else "s"}", Modifier.weight(1f), fontSize = 11.sp,
                textAlign = androidx.compose.ui.text.style.TextAlign.End, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val sel = selected
        if (sel != null) {
            val list = Analytics.dayExpenses(input.txns, sel)
            Column(Modifier.padding(top = 8.dp)) {
                Text(sel.format(DateTimeFormatter.ofPattern("EEEE, d MMMM")) + " · " + hidden(Money.format(list.sumOf { it.amountPaise }, showPaise = false)),
                    style = MaterialTheme.typography.labelLarge)
                if (list.isEmpty()) Text("No saved spending on this day.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                list.forEach { t ->
                    Row(Modifier.fillMaxWidth().then(if (onOpenTxn != null) Modifier.clickable { t.id.toLongOrNull()?.let(onOpenTxn) } else Modifier).padding(vertical = 6.dp)) {
                        Column(Modifier.weight(1f)) {
                            Text(t.merchant ?: "Unknown", fontSize = 14.sp)
                            Text(t.categoryId?.let(categoryName) ?: "Uncategorised", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text(hidden(Money.format(t.amountPaise, showPaise = false)), fontSize = 14.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        } else Text("Tap a day to see what you spent.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
    }
}
