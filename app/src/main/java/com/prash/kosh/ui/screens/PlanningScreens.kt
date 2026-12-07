package com.prash.kosh.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.data.PersonEntity
import com.prash.kosh.data.PlanFlow
import com.prash.kosh.data.SettlementEntity
import com.prash.kosh.data.SharedBillEntity
import com.prash.kosh.data.SharedBillView
import com.prash.kosh.data.SharedShareEntity
import com.prash.kosh.data.deleteSharedBill
import com.prash.kosh.data.planFlows
import com.prash.kosh.data.recordMyShare
import com.prash.kosh.data.runway
import com.prash.kosh.data.saveSharedBill
import com.prash.kosh.data.sharedBalances
import com.prash.kosh.engine.Money
import com.prash.kosh.engine.Planning
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.CategoryPickerDialog
import com.prash.kosh.ui.components.EmptyState
import com.prash.kosh.ui.components.IST
import com.prash.kosh.ui.components.KeyValue
import com.prash.kosh.ui.components.MonthSwitcher
import com.prash.kosh.ui.components.SectionCard
import com.prash.kosh.ui.components.categoryPath
import com.prash.kosh.ui.components.formatDay
import com.prash.kosh.ui.theme.Expense
import com.prash.kosh.ui.theme.Income
import com.prash.kosh.ui.theme.forTheme
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter

/* ------------------------------------------------------------------ bills & EMI calendar */

@OptIn(ExperimentalCoroutinesApi::class)
@Composable
fun rememberPlanFlows(main: MainViewModel): List<PlanFlow> {
    val db = main.repo.db
    val flow = remember {
        combine(db.recurring().observeAll(), db.investments().observeAll(), db.investments().observeTotals()) { _, _, _ -> }
            .mapLatest { main.repo.planFlows(LocalDate.now(IST)) }
    }
    return flow.collectAsState(initial = emptyList()).value
}

/** Month grid of what is due each day: bills and EMIs in red, incomes in green. Tap a day to list it. */
@Composable
fun BillsCalendar(main: MainViewModel) {
    val flows = rememberPlanFlows(main)
    val today = LocalDate.now(IST)
    var month by remember { mutableStateOf(YearMonth.from(today)) }
    var picked by remember { mutableIntStateOf(if (YearMonth.from(today) == month) today.dayOfMonth else 0) }
    val cal = remember(flows, month) { Planning.calendar(flows.map { it.flow }, month) }
    val out = cal.values.flatten().filter { !it.income }.sumOf { it.amountPaise }
    val inc = cal.values.flatten().filter { it.income }.sumOf { it.amountPaise }
    val expense = Expense.forTheme(); val income = Income.forTheme()

    SectionCard(title = "Bills & EMI calendar") {
        MonthSwitcher(month) { month = it; picked = 0 }
        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
            Text("Going out ${Money.format(out, showPaise = false)}", Modifier.weight(1f), fontSize = 12.sp, color = expense)
            Text("Coming in ${Money.format(inc, showPaise = false)}", fontSize = 12.sp, color = income)
        }
        Row(Modifier.fillMaxWidth()) {
            listOf("M", "T", "W", "T", "F", "S", "S").forEach {
                Text(it, Modifier.weight(1f), textAlign = TextAlign.Center, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        val lead = month.atDay(1).dayOfWeek.value - 1 // Monday first
        val cells = lead + month.lengthOfMonth()
        for (w in 0 until (cells + 6) / 7) {
            Row(Modifier.fillMaxWidth()) {
                for (c in 0 until 7) {
                    val day = w * 7 + c - lead + 1
                    Box(Modifier.weight(1f).aspectRatio(1f).padding(2.dp)) {
                        if (day in 1..month.lengthOfMonth()) {
                            val items = cal[day].orEmpty()
                            val isToday = month.atDay(day) == today
                            val sel = day == picked
                            Column(
                                Modifier.fillMaxSize().clip(RoundedCornerShape(6.dp))
                                    .background(if (sel) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface)
                                    .then(if (isToday) Modifier.border(1.5.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(6.dp)) else Modifier)
                                    .clickable { picked = day }
                                    .semantics { contentDescription = "$day ${month.month}: ${items.size} due" },
                                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
                            ) {
                                Text("$day", fontSize = 12.sp, fontWeight = if (isToday) FontWeight.Bold else FontWeight.Normal)
                                if (items.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                    items.take(3).forEach { f -> Box(Modifier.size(6.dp).clip(CircleShape).background(if (f.income) income else expense)) }
                                }
                            }
                        }
                    }
                }
            }
        }
        if (picked > 0) {
            val date = month.atDay(picked)
            val items = cal[picked].orEmpty()
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Text(date.format(DateTimeFormatter.ofPattern("EEEE, d MMMM")), fontWeight = FontWeight.Medium, fontSize = 13.sp)
            if (items.isEmpty()) Text("Nothing due.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            items.forEach { f ->
                val kind = flows.firstOrNull { it.flow.key == f.key }?.kind ?: "RECURRING"
                KeyValue("${f.name} · ${if (f.income) "Income" else kindLabel(kind)}",
                    (if (f.income) "+" else "") + Money.format(f.amountPaise, showPaise = false), valueColor = if (f.income) income else MaterialTheme.colorScheme.onSurface)
            }
        }
    }
}

/* ------------------------------------------------------------------ cashflow runway */

@OptIn(ExperimentalCoroutinesApi::class)
@Composable
fun rememberRunway(main: MainViewModel): Planning.Forecast? {
    val db = main.repo.db
    val flow = remember {
        combine(db.recurring().observeAll(), db.investments().observeAll(), db.transactions().observeAccountFlows()) { _, _, _ -> }
            .mapLatest { main.repo.runway() }
    }
    return flow.collectAsState(initial = null).value
}

@Composable
fun RunwayScreen(main: MainViewModel, onBack: () -> Unit) {
    val f = rememberRunway(main)
    val today = LocalDate.now(IST)
    var days by remember { mutableIntStateOf(90) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("Cashflow runway", onBack) }
        if (f == null) { item { Text("Working it out…") }; return@LazyColumn }
        item {
            SectionCard {
                Text("Spendable money today: bank, wallets and cash, minus card dues.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                KeyValue("Today", Money.format(f.startPaise, showPaise = false), bold = true)
                listOf(30, 90, 365).forEach { d ->
                    val v = f.at(d)
                    KeyValue("In $d days (${today.plusDays(d.toLong()).short()})", Money.format(v, showPaise = false),
                        valueColor = if (v < 0) Expense.forTheme() else MaterialTheme.colorScheme.onSurface)
                }
                HorizontalDivider(Modifier.padding(vertical = 6.dp))
                Text(
                    (if (f.startPaise < 0) "Card dues are already more than your bank, wallet and cash balances." else null)
                        ?: f.runsOutOn?.let { "At this pace the money runs out around ${it.short()} (${Planning.daysBetween(today, it)} days)." }
                        ?: "Money lasts through the next year at this pace. Lowest point: ${Money.format(f.lowestPaise, showPaise = false)} on ${f.lowestOn.short()}.",
                    fontWeight = FontWeight.Medium, color = if (f.runsOutOn != null) Expense.forTheme() else MaterialTheme.colorScheme.onSurface,
                )
            }
        }
        item {
            SectionCard(title = "Projected balance") {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(30, 90, 365).forEach { d -> FilterChip(days == d, { days = d }, label = { Text(if (d == 365) "1 year" else "$d days") }) }
                }
                RunwayChart(f.daily.take(days + 1), today)
            }
        }
        item {
            SectionCard(title = "How this is worked out") {
                Text("• Recurring incomes and bills land on their due dates (overdue ones today).\n" +
                    "• LIC, insurance, bond and RD instalments land on their due dates.\n" +
                    "• Everyday spending comes off at ${Money.format(f.dailySpendPaise, showPaise = false)} a day — your average of the last 90 days, leaving out recurring payments.\n" +
                    "• An estimate on this phone only; nothing leaves the device.", fontSize = 13.sp)
            }
        }
    }
}

/** Line chart of the projected balance with a zero line; drag or tap to read a day. */
@Composable
private fun RunwayChart(values: List<Long>, today: LocalDate) {
    if (values.size < 2) return
    var sel by remember(values.size) { mutableIntStateOf(-1) }
    val line = MaterialTheme.colorScheme.primary
    val grid = MaterialTheme.colorScheme.outlineVariant
    val zero = Expense.forTheme()
    val ring = MaterialTheme.colorScheme.surface
    val max = maxOf(values.max(), 0L).toFloat(); val min = minOf(values.min(), 0L).toFloat()
    val span = (max - min).takeIf { it > 0f } ?: 1f
    val i = sel.takeIf { it in values.indices }
    Text(
        if (i == null) "Tap or drag on the chart to read a day." else "${today.plusDays(i.toLong()).short()}: ${Money.format(values[i], showPaise = false)}",
        fontSize = 13.sp, fontWeight = if (i == null) FontWeight.Normal else FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp),
    )
    Row(Modifier.fillMaxWidth().padding(top = 4.dp)) {
        Column(Modifier.height(180.dp).padding(end = 6.dp), verticalArrangement = Arrangement.SpaceBetween) {
            Text(Money.compact(max.toLong()), fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(Money.compact(min.toLong()), fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Canvas(
            Modifier.weight(1f).height(180.dp)
                .pointerInput(values.size) { detectTapGestures { o -> sel = ((o.x / size.width) * (values.size - 1)).toInt().coerceIn(0, values.size - 1) } }
                .pointerInput(values.size) { detectDragGestures { c, _ -> sel = ((c.position.x / size.width) * (values.size - 1)).toInt().coerceIn(0, values.size - 1) } }
                .semantics { contentDescription = "Projected balance from ${Money.format(values.first(), showPaise = false)} to ${Money.format(values.last(), showPaise = false)}" },
        ) {
            val x = { k: Int -> k * size.width / (values.size - 1) }
            val y = { v: Float -> size.height - (v - min) / span * size.height }
            drawLine(grid, Offset(0f, y(max)), Offset(size.width, y(max)), 1f)
            drawLine(grid, Offset(0f, size.height), Offset(size.width, size.height), 1f)
            drawLine(zero, Offset(0f, y(0f)), Offset(size.width, y(0f)), 1.5f, pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f)))
            val p = Path()
            values.forEachIndexed { k, v -> if (k == 0) p.moveTo(x(k), y(v.toFloat())) else p.lineTo(x(k), y(v.toFloat())) }
            drawPath(p, line, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round))
            if (i != null) {
                drawLine(grid, Offset(x(i), 0f), Offset(x(i), size.height), 1.5f)
                drawCircle(ring, 6.dp.toPx(), Offset(x(i), y(values[i].toFloat())))
                drawCircle(line, 4.dp.toPx(), Offset(x(i), y(values[i].toFloat())))
            }
        }
    }
    Row(Modifier.fillMaxWidth().padding(start = 40.dp)) {
        Text("Today", Modifier.weight(1f), fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(today.plusDays((values.size - 1).toLong()).short(), fontSize = 10.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/* ------------------------------------------------------------------ shared expenses */

private const val ME = -1L // UI key for "me" (stored as null)
private fun Long.orMe(): Long? = if (this == ME) null else this

@Composable
fun SharedScreen(main: MainViewModel, onBack: () -> Unit) {
    val dao = main.repo.db.shared()
    val people by dao.observePeople().collectAsState(initial = emptyList())
    val billRows by dao.observeBills().collectAsState(initial = emptyList())
    val shares by dao.observeShares().collectAsState(initial = emptyList())
    val settlements by dao.observeSettlements().collectAsState(initial = emptyList())
    val bills = remember(billRows, shares) { val by = shares.groupBy { it.billId }; billRows.map { SharedBillView(it, by[it.id].orEmpty()) } }
    val (net, plan) = remember(bills, settlements) { sharedBalances(bills, settlements) }
    val name = { id: Long? -> if (id == null) "You" else people.firstOrNull { it.id == id }?.name ?: "Someone" }
    val scope = rememberCoroutineScope()
    var editing by remember { mutableStateOf<SharedBillView?>(null) }
    var settling by remember { mutableStateOf<Planning.Transfer?>(null) }
    var addingPerson by remember { mutableStateOf(false) }
    val now = System.currentTimeMillis()

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("Shared expenses", onBack) }
        item {
            SectionCard(title = "Balances") {
                val mine = net[null] ?: 0
                Text(when {
                    mine > 0 -> "Others owe you ${Money.format(mine)}"
                    mine < 0 -> "You owe ${Money.format(-mine)}"
                    else -> "You are all settled up."
                }, fontWeight = FontWeight.SemiBold, color = if (mine > 0) Income.forTheme() else if (mine < 0) Expense.forTheme() else MaterialTheme.colorScheme.onSurface)
                people.filter { (net[it.id] ?: 0) != 0L }.forEach { p ->
                    val v = net[p.id] ?: 0
                    KeyValue(p.name, if (v > 0) "is owed ${Money.format(v)}" else "owes ${Money.format(-v)}")
                }
                if (plan.isNotEmpty()) {
                    HorizontalDivider(Modifier.padding(vertical = 6.dp))
                    Text("Simplest way to settle up", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    plan.forEach { t ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("${name(t.from)} → ${name(t.to)}: ${Money.format(t.paise)}", Modifier.weight(1f), fontSize = 14.sp)
                            TextButton(onClick = { settling = t }) { Text("Record") }
                        }
                    }
                }
            }
        }
        item {
            SectionCard(title = "People") {
                @OptIn(ExperimentalLayoutApi::class)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    people.forEach { p -> FilterChip(false, {}, label = { Text(p.name) }) }
                    TextButton(onClick = { addingPerson = true }) { Text("+ Add person") }
                }
            }
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Bills", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                TextButton(enabled = people.isNotEmpty(), onClick = {
                    editing = SharedBillView(SharedBillEntity(title = "", dateMillis = now, totalPaise = 0, createdAt = now), emptyList())
                }) { Text("+ Add bill") }
            }
        }
        if (bills.isEmpty()) item { EmptyState(if (people.isEmpty()) "Add the people you share costs with, then add a bill — a trip, a dinner, the flat's electricity." else "No shared bills yet.") }
        items(bills, key = { it.bill.id }) { b ->
            SectionCard(Modifier.clickable { editing = b }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(b.bill.title, fontWeight = FontWeight.Medium)
                        Text("${formatDay(b.bill.dateMillis)}${b.bill.groupName?.let { " · $it" } ?: ""} · paid by ${name(b.bill.paidById)} · ${b.shares.size} people",
                            fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(Money.format(b.bill.totalPaise, showPaise = false), fontWeight = FontWeight.SemiBold)
                }
            }
        }
        if (settlements.isNotEmpty()) item {
            SectionCard(title = "Settlements") {
                settlements.forEach { s ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("${formatDay(s.dateMillis)} · ${name(s.fromPersonId)} paid ${name(s.toPersonId)}", Modifier.weight(1f), fontSize = 13.sp)
                        Text(Money.format(s.amountPaise), fontSize = 13.sp)
                        TextButton(onClick = { scope.launch { dao.deleteSettlement(s.id) } }) { Text("Undo") }
                    }
                }
            }
        }
    }

    if (addingPerson) {
        var n by remember { mutableStateOf("") }
        AlertDialog(onDismissRequest = { addingPerson = false }, title = { Text("Add person") },
            text = { OutlinedTextField(n, { n = it }, label = { Text("Name") }, singleLine = true) },
            confirmButton = { TextButton(enabled = n.isNotBlank(), onClick = { scope.launch { dao.upsertPerson(PersonEntity(name = n.trim(), createdAt = System.currentTimeMillis())); addingPerson = false } }) { Text("Add") } },
            dismissButton = { TextButton(onClick = { addingPerson = false }) { Text("Cancel") } })
    }
    settling?.let { t ->
        var amt by remember(t) { mutableStateOf(paiseText(t.paise)) }
        AlertDialog(onDismissRequest = { settling = null }, title = { Text("${name(t.from)} pays ${name(t.to)}") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    MoneyField("Amount (₹)", amt, { amt = it })
                    Text("This only records the settlement. If the money moved through your bank, Kosh already has that transfer from the SMS.", fontSize = 12.sp)
                }
            },
            confirmButton = {
                TextButton(enabled = (Money.parseToPaise(amt) ?: 0) > 0, onClick = {
                    scope.launch {
                        dao.insertSettlement(SettlementEntity(fromPersonId = t.from, toPersonId = t.to, amountPaise = Money.parseToPaise(amt) ?: 0, dateMillis = System.currentTimeMillis()))
                        settling = null
                    }
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { settling = null }) { Text("Cancel") } })
    }
    editing?.let { b -> SharedBillDialog(main, b, people) { editing = null } }
}

/** Shares for [members] in [mode]; null with a reason when the entries don't add up. */
internal fun computeShares(totalPaise: Long, mode: String, members: List<Long>, values: Map<Long, String>): Pair<List<Long>?, String?> {
    if (members.isEmpty()) return null to "Pick who shares this bill."
    if (totalPaise <= 0) return null to "Enter the total."
    fun num(id: Long) = values[id]?.trim()?.replace(",", "")?.toDoubleOrNull() ?: 0.0
    return when (mode) {
        "EXACT" -> {
            val parts = members.map { Money.parseToPaise(values[it] ?: "") ?: 0L }
            if (parts.sum() != totalPaise) null to "The amounts add up to ${Money.format(parts.sum())}, not ${Money.format(totalPaise)}." else parts to null
        }
        "PERCENT" -> {
            val w = members.map { num(it) }
            if (kotlin.math.abs(w.sum() - 100.0) > 0.001) null to "The percentages add up to ${"%.2f".format(w.sum())}, not 100." else Planning.splitWeighted(totalPaise, w) to null
        }
        "SHARES" -> {
            val w = members.map { num(it) }
            if (w.sum() <= 0 || w.any { it < 0 }) null to "Give each person a number of shares." else Planning.splitWeighted(totalPaise, w) to null
        }
        else -> Planning.splitEqual(totalPaise, members.size) to null
    }
}

@Composable
private fun SharedBillDialog(main: MainViewModel, b: SharedBillView, people: List<PersonEntity>, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    val byId by main.categoriesById.collectAsState()
    val ids = listOf(ME) + people.filter { !it.archived || b.shares.any { s -> s.personId == it.id } }.map { it.id }
    val label = { id: Long -> if (id == ME) "You" else people.firstOrNull { it.id == id }?.name ?: "Someone" }
    var title by remember { mutableStateOf(b.bill.title) }
    var group by remember { mutableStateOf(b.bill.groupName ?: "") }
    var total by remember { mutableStateOf(paiseText(b.bill.totalPaise)) }
    var paidBy by remember { mutableStateOf(b.bill.paidById ?: ME) }
    var mode by remember { mutableStateOf(b.bill.splitMode) }
    val included = remember { mutableStateMapOf<Long, Boolean>().apply { (if (b.shares.isEmpty()) listOf(ME) else b.shares.map { it.personId ?: ME }).forEach { put(it, true) } } }
    val values = remember { mutableStateMapOf<Long, String>().apply { b.shares.forEach { put(it.personId ?: ME, paiseText(it.sharePaise)) } } }
    var asExpense by remember { mutableStateOf(false) }
    var cat by remember { mutableStateOf<String?>("other") }
    var pickCat by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }

    val totalPaise = Money.parseToPaise(total) ?: 0
    val members = ids.filter { included[it] == true }
    val (parts, problem) = computeShares(totalPaise, mode, members, values)
    val myShare = parts?.let { p -> members.indexOf(ME).takeIf { it >= 0 }?.let { p[it] } } ?: 0

    AlertDialog(
        onDismissRequest = onDone,
        title = { Text(if (b.bill.id == 0L) "New shared bill" else "Shared bill") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(title, { title = it }, label = { Text("What was it? (e.g. Goa villa)") }, singleLine = true)
                OutlinedTextField(group, { group = it }, label = { Text("Group (optional, e.g. Goa trip)") }, singleLine = true)
                MoneyField("Total (₹)", total, { total = it })
                Text("Paid by", fontSize = 12.sp)
                @OptIn(ExperimentalLayoutApi::class)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { ids.forEach { id -> FilterChip(paidBy == id, { paidBy = id }, label = { Text(label(id)) }) } }
                Text("Split", fontSize = 12.sp)
                @OptIn(ExperimentalLayoutApi::class)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("EQUAL" to "Equally", "EXACT" to "Amounts", "PERCENT" to "Percent", "SHARES" to "Shares").forEach { (k, l) -> FilterChip(mode == k, { mode = k }, label = { Text(l) }) }
                }
                ids.forEachIndexed { _, id ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Switch(included[id] == true, { included[id] = it })
                        Text("  ${label(id)}", Modifier.weight(1f))
                        if (included[id] == true) {
                            if (mode == "EQUAL") Text(parts?.getOrNull(members.indexOf(id))?.let { Money.format(it) } ?: "", fontSize = 13.sp)
                            else OutlinedTextField(values[id] ?: "", { values[id] = it }, Modifier.padding(start = 8.dp).fillMaxWidth(0.45f), singleLine = true,
                                label = { Text(when (mode) { "EXACT" -> "₹"; "PERCENT" -> "%"; else -> "shares" }) })
                        }
                    }
                }
                if (mode != "EQUAL" && mode != "EXACT" && parts != null)
                    Text(members.mapIndexed { k, id -> "${label(id)} ${Money.format(parts[k])}" }.joinToString(" · "), fontSize = 12.sp)
                problem?.let { Text(it, color = Expense.forTheme(), fontSize = 12.sp) }
                if (b.bill.transactionId == null && myShare > 0) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.clickable { asExpense = !asExpense }) {
                        Switch(asExpense, { asExpense = it }); Text("  Also record my share (${Money.format(myShare)}) as an expense", fontSize = 13.sp)
                    }
                    if (asExpense) {
                        OutlinedButton(onClick = { pickCat = true }) { Text(categoryPath(cat, byId)) }
                        if (paidBy == ME) Text("If you paid the whole bill from your bank, Kosh already has the full amount from the SMS — split that transaction instead of recording your share again.", fontSize = 12.sp)
                    }
                }
                if (b.bill.id != 0L) TextButton(onClick = { confirmDelete = true }) { Text("Delete this bill", color = Expense.forTheme()) }
            }
        },
        confirmButton = {
            TextButton(enabled = parts != null && title.isNotBlank(), onClick = {
                scope.launch {
                    var txnId = b.bill.transactionId
                    if (asExpense && txnId == null && myShare > 0) txnId = main.repo.recordMyShare(title.trim(), myShare, b.bill.dateMillis, null, cat)
                    main.repo.saveSharedBill(
                        b.bill.copy(title = title.trim(), groupName = group.trim().ifEmpty { null }, totalPaise = totalPaise, paidById = paidBy.orMe(), splitMode = mode, transactionId = txnId),
                        members.mapIndexed { k, id -> SharedShareEntity(billId = 0, personId = id.orMe(), sharePaise = parts!![k]) })
                    onDone()
                }
            }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDone) { Text("Cancel") } },
    )
    if (pickCat) CategoryPickerDialog(main.categories.collectAsState().value, setOf("EXPENSE"), onPick = { cat = it.id; pickCat = false }, onDismiss = { pickCat = false })
    if (confirmDelete) AlertDialog(onDismissRequest = { confirmDelete = false }, title = { Text("Delete “${b.bill.title}”?") },
        text = { Text("Balances are worked out again without it. A transaction recorded for your share stays.") },
        confirmButton = { TextButton(onClick = { scope.launch { main.repo.deleteSharedBill(b.bill.id); confirmDelete = false; onDone() } }) { Text("Delete") } },
        dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancel") } })
}
