package com.prash.kosh.ui.screens

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Money
import com.prash.kosh.ui.components.hidden
import com.prash.kosh.ui.components.standardSpec
import com.prash.kosh.ui.theme.Income
import com.prash.kosh.ui.theme.Warning
import com.prash.kosh.ui.theme.forTheme
import java.time.LocalDate
import java.time.format.DateTimeFormatter

/** "1 year 3 months" style duration. */
fun monthsText(m: Int): String {
    val y = m / 12; val r = m % 12
    val parts = listOfNotNull(if (y > 0) "$y year${if (y == 1) "" else "s"}" else null, if (r > 0 || y == 0) "$r month${if (r == 1) "" else "s"}" else null)
    return parts.joinToString(" ")
}

/** Plain-words result line of a simulation (shared wording with the web's simulationText). */
fun simulationText(s: Analytics.GoalSimulation): String = when {
    s.remaining == 0L -> "This goal is already reached."
    s.months == null -> "Choose an amount to see when you would reach it."
    else -> "Reached in ${monthsText(s.months)}, around ${s.projectedDate!!.format(DateTimeFormatter.ofPattern("MMM yyyy"))}" + when {
        s.monthsVsTarget == null -> "."
        s.monthsVsTarget > 0 -> " — ${monthsText(s.monthsVsTarget)} after your target."
        s.monthsVsTarget < 0 -> " — ${monthsText(-s.monthsVsTarget)} before your target."
        else -> " — in your target month."
    }
}

/**
 * Goal simulator (1.5.0): try different monthly amounts and see the projected completion date (Analytics.goalSimulation,
 * same rules as the web). Only a what-if: nothing is saved and no money moves.
 */
@Composable
fun GoalSimulator(targetPaise: Long, contributions: List<Analytics.Contribution>, targetDate: LocalDate?, today: LocalDate) {
    val report = Analytics.goalReport(targetPaise, contributions, targetDate, today)
    if (report.remaining == 0L) return
    val scale = Analytics.goalSimulatorScale(report)
    var open by remember { mutableStateOf(false) }
    var monthly by remember(scale) { mutableLongStateOf(scale.start) }
    Column(Modifier.animateContentSize(standardSpec())) {
        TextButton(onClick = { open = !open }) { Text(if (open) "Hide what-if" else "What if I save a different amount?") }
        if (open) {
            val sim = Analytics.goalSimulation(targetPaise, contributions, targetDate, today, monthly)
            val steps = (scale.max / scale.step).toInt()
            Text("Save ${hidden(Money.format(monthly, showPaise = false))} a month", fontWeight = FontWeight.Medium)
            Slider(
                value = (monthly / scale.step).toFloat(), onValueChange = { monthly = (kotlin.math.round(it).toLong().coerceIn(1, steps.toLong())) * scale.step },
                valueRange = 1f..steps.toFloat(), // continuous track; the value snaps to whole steps above
                modifier = Modifier.semantics { contentDescription = "Monthly amount" },
            )
            Text(simulationText(sim), fontSize = 13.sp,
                color = when (sim.onTrack) { true -> Income.forTheme(); false -> Warning.forTheme(); null -> MaterialTheme.colorScheme.onSurface })
            Row(Modifier.padding(top = 2.dp)) {
                listOfNotNull(report.monthlyPace.takeIf { it > 0 }?.let { "Recent pace" to it }, report.requiredMonthly?.takeIf { it > 0 }?.let { "Needed for target" to it }).forEach { (l, v) ->
                    TextButton(onClick = { monthly = v.coerceIn(scale.step, scale.max) }) { Text("$l ${hidden(Money.format(v, showPaise = false))}", fontSize = 12.sp) }
                }
            }
            Text("A what-if only: nothing is saved and no money moves.", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
