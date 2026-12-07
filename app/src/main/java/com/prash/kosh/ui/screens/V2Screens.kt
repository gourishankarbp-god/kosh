@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.prash.kosh.ui.screens

import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.KoshApp
import com.prash.kosh.data.*
import com.prash.kosh.engine.Metrics
import com.prash.kosh.engine.Money
import com.prash.kosh.engine.ReceiptParser
import com.prash.kosh.engine.Shared
import com.prash.kosh.engine.Tax
import com.prash.kosh.engine.TxnStatus
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.*
import com.prash.kosh.ui.theme.Expense
import com.prash.kosh.ui.theme.Income
import com.prash.kosh.ui.theme.forTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/*
 * Kosh 2.0 phone screens: Loans (lent & borrowed), transfers to people, receipts, duplicate compare,
 * shared bills, runway, bills calendar, returns, tax export, recovery phrase, debit cards.
 * Logic lives in data/LoanOps.kt and data/V2Ops.kt (twins of web/src/loans.ts and v2.ts).
 */

private val IST: ZoneId = ZoneId.of("Asia/Kolkata")
private val dayFmt = DateTimeFormatter.ofPattern("d MMM yyyy")
private fun today(): LocalDate = LocalDate.now(IST)
private fun nowNoon(): Long = today().atTime(12, 0).atZone(IST).toInstant().toEpochMilli()
private fun m(p: Long) = Money.format(p, showPaise = false)
/** Spring with no bounce (Apple-style default) for sizes and positions. */
private val calm = spring<androidx.compose.ui.unit.IntSize>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMediumLow)

@Composable
private fun Muted(text: String, size: Int = 12) = Text(text, fontSize = size.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Avatar(name: String, lent: Boolean, size: Int = 40) {
    val bg = if (lent) Income.forTheme().copy(alpha = .15f) else Expense.forTheme().copy(alpha = .15f)
    Box(Modifier.size(size.dp).clip(CircleShape).background(bg), contentAlignment = Alignment.Center) {
        Text(name.trim().take(1).uppercase().ifEmpty { "?" }, fontWeight = FontWeight.Bold, color = if (lent) Income.forTheme() else Expense.forTheme())
    }
}

/* ================================================================== Loans */

@Composable
fun rememberLoans(main: MainViewModel): List<Loan> {
    val txns by main.repo.db.transactions().observeChangeKey().collectAsState(initial = "")
    val accts by main.accounts.collectAsState()
    val rules by main.repo.db.recurring().observeAll().collectAsState(initial = emptyList())
    var loans by remember { mutableStateOf(emptyList<Loan>()) }
    LaunchedEffect(txns, accts, rules) { loans = withContext(Dispatchers.IO) { main.repo.loans() } }
    return loans
}

/** "Owes you / You owe" card for Home; opens Plan › Loans. */
@Composable
fun LoansSummaryCard(main: MainViewModel, onOpen: () -> Unit) {
    val open = rememberLoans(main).filter { !it.closed }
    if (open.isEmpty()) return
    val owed = open.filter { it.kind == LoanKind.LENT }.sumOf { it.pending.coerceAtLeast(0) }
    val owe = open.filter { it.kind == LoanKind.BORROWED }.sumOf { it.pending.coerceAtLeast(0) }
    SectionCard(Modifier.clickable(onClick = onOpen), title = "Lent & borrowed") {
        if (owed > 0) KeyValue("Owed to you (${open.count { it.kind == LoanKind.LENT && it.pending > 0 }})", m(owed), valueColor = Income.forTheme())
        if (owe > 0) KeyValue("You owe (${open.count { it.kind == LoanKind.BORROWED && it.pending > 0 }})", m(owe), valueColor = Expense.forTheme())
        if (owed == 0L && owe == 0L) Muted("All open loans are settled — close them under Plan › Loans.")
    }
}

@Composable
fun LoansScreen(main: MainViewModel, onBack: () -> Unit, onOpenTxn: (Long) -> Unit) {
    val all = rememberLoans(main)
    val scope = rememberCoroutineScope()
    var show by remember { mutableStateOf<LoanKind?>(null) }
    var dialog by remember { mutableStateOf<Triple<LoanKind, Loan?, LoanStep>?>(null) }
    var history by remember { mutableStateOf<Long?>(null) }
    var closing by remember { mutableStateOf<Loan?>(null) }
    var dueFor by remember { mutableStateOf<Loan?>(null) }
    val open = all.filter { !it.closed }; val closed = all.filter { it.closed }
    val owed = open.filter { it.kind == LoanKind.LENT }.sumOf { it.pending.coerceAtLeast(0) }
    val owe = open.filter { it.kind == LoanKind.BORROWED }.sumOf { it.pending.coerceAtLeast(0) }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("Loans", onBack) }
        item {
            SectionCard {
                Row { Figure("Owed to you", m(owed), Modifier.weight(1f), sub = "${open.count { it.kind == LoanKind.LENT }} open", color = Income.forTheme())
                    Figure("You owe", m(owe), Modifier.weight(1f), sub = "${open.count { it.kind == LoanKind.BORROWED }} open", color = if (owe > 0) Expense.forTheme() else MaterialTheme.colorScheme.onSurface) }
                KeyValue("Net position", m(owed - owe), bold = true)
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { dialog = Triple(LoanKind.LENT, null, LoanStep.PRINCIPAL) }) { Text("I lent") }
                OutlinedButton(onClick = { dialog = Triple(LoanKind.BORROWED, null, LoanStep.PRINCIPAL) }) { Text("I borrowed") }
            }
        }
        if (open.isNotEmpty()) item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(show == null, { show = null }, label = { Text("All (${open.size})") })
                FilterChip(show == LoanKind.LENT, { show = LoanKind.LENT }, label = { Text("Lent") })
                FilterChip(show == LoanKind.BORROWED, { show = LoanKind.BORROWED }, label = { Text("Borrowed") })
            }
        }
        if (open.isEmpty()) item { EmptyState("No open loans. Use “I lent” when you give money to someone: it leaves the account you choose, is not counted as spending, and stays here until you close it.") }
        items(open.filter { show == null || it.kind == show }, key = { it.account.id }) { l ->
            val lent = l.kind == LoanKind.LENT; val settled = l.pending <= 0
            SectionCard(Modifier.animateContentSize(calm)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(l.person, lent)
                    Column(Modifier.weight(1f).padding(start = 12.dp)) {
                        Text(l.person, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                        Muted((if (lent) "You lent" else "You borrowed") + if (l.startMillis > 0) " · ${formatDay(l.startMillis)}" else "")
                    }
                    Pill(if (settled) "Settled" else if (lent) "Owes you" else "You owe",
                        (if (settled) MaterialTheme.colorScheme.surfaceVariant else if (lent) Income.forTheme().copy(alpha = .15f) else Expense.forTheme().copy(alpha = .15f)),
                        if (settled) MaterialTheme.colorScheme.onSurfaceVariant else if (lent) Income.forTheme() else Expense.forTheme())
                }
                Row(Modifier.padding(top = 12.dp)) {
                    Figure(if (lent) "Lent" else "Borrowed", m(l.principal), Modifier.weight(1f))
                    Figure(if (lent) "Received" else "Paid back", m(l.settled), Modifier.weight(1f))
                    Figure(if (l.pending < 0) "Extra" else "Pending", m(kotlin.math.abs(l.pending)), Modifier.weight(1f))
                }
                BudgetBar(l.progress, Modifier.padding(vertical = 6.dp))
                Muted("${l.progress}% ${if (lent) "received back" else "paid back"}")
                if (!settled) {
                    val overdue = l.due != null && l.due.isBefore(today())
                    Text((l.due?.let { (if (lent) "Due back " else "Pay back by ") + it.format(dayFmt) + if (overdue) " — overdue" else "" } ?: "No due date") + "  ·  change",
                        Modifier.clickable { dueFor = l }.padding(top = 6.dp), fontSize = 13.sp,
                        color = if (overdue) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
                }
                Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Button(onClick = { dialog = Triple(l.kind, l, LoanStep.REPAYMENT) }, contentPadding = PaddingValues(horizontal = 12.dp)) { Text(if (lent) "Money received" else "I paid back", fontSize = 13.sp) }
                    OutlinedButton(onClick = { dialog = Triple(l.kind, l, LoanStep.PRINCIPAL) }, contentPadding = PaddingValues(horizontal = 12.dp)) { Text(if (lent) "Lend more" else "Borrow more", fontSize = 13.sp) }
                }
                Row {
                    TextButton(onClick = { history = if (history == l.account.id) null else l.account.id }) { Text(if (history == l.account.id) "Hide history" else "History (${l.entries.size})") }
                    TextButton(onClick = { closing = l }) { Text("Close loan") }
                }
                AnimatedVisibility(history == l.account.id) {
                    Column {
                        l.entries.asReversed().forEach { t ->
                            val outFromLoan = t.accountId == l.account.id
                            val principal = if (lent) !outFromLoan else outFromLoan
                            Row(Modifier.fillMaxWidth().clickable { onOpenTxn(t.id) }.padding(vertical = 6.dp)) {
                                Column(Modifier.weight(1f)) {
                                    Text(if (principal) (if (lent) "Lent" else "Borrowed") else (if (lent) "Received back" else "Paid back"), fontSize = 14.sp)
                                    Muted(formatDay(t.dateMillis) + (t.note?.takeIf { !isAutoLoanNote(it) }?.let { " · $it" } ?: ""))
                                }
                                Text((if (principal) "+" else "−") + m(t.amountPaise), fontSize = 14.sp)
                            }
                        }
                    }
                }
            }
        }
        if (closed.isNotEmpty()) item {
            SectionCard(title = "Closed loans (${closed.size})") {
                closed.forEach { l ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Avatar(l.person, l.kind == LoanKind.LENT, 30)
                        Column(Modifier.weight(1f).padding(start = 10.dp)) {
                            Text(l.person, fontWeight = FontWeight.Medium)
                            Muted("${l.kind.label} ${m(l.principal)}" + if (l.pending != 0L) " · ${m(kotlin.math.abs(l.pending))} ${if (l.pending > 0) "written off" else "extra"}" else " · settled")
                        }
                        TextButton(onClick = { scope.launch { main.repo.setLoanClosed(l.account.id, false) } }) { Text("Reopen") }
                    }
                }
            }
        }
        item { Spacer(Modifier.height(40.dp)) }
    }

    dialog?.let { (kind, loan, step) -> LoanMoveDialog(main, kind, loan, step) { dialog = null } }
    closing?.let { l ->
        AlertDialog(onDismissRequest = { closing = null }, title = { Text("Close the loan with ${l.person}?") },
            text = { Text(if (l.pending > 0) "${m(l.pending)} is still ${if (l.kind == LoanKind.LENT) "unpaid by" else "unpaid to"} ${l.person}. Closing treats it as settled / written off. You can reopen it." else "It moves to Closed loans. You can reopen it.") },
            confirmButton = { TextButton({ scope.launch { main.repo.setLoanClosed(l.account.id, true); closing = null } }) { Text("Close") } },
            dismissButton = { TextButton({ closing = null }) { Text("Cancel") } })
    }
    dueFor?.let { l ->
        val state = rememberDatePickerState(initialSelectedDateMillis = (l.due ?: today().plusMonths(1)).toEpochDay() * 86_400_000L)
        DatePickerDialog(onDismissRequest = { dueFor = null }, confirmButton = {
            TextButton({ val d = state.selectedDateMillis?.let { LocalDate.ofEpochDay(it / 86_400_000L) }
                scope.launch { main.repo.setLoanDue(l.account.id, d, l.pending.coerceAtLeast(0)); dueFor = null } }) { Text("Save") }
        }, dismissButton = { Row { if (l.due != null) TextButton({ scope.launch { main.repo.setLoanDue(l.account.id, null, 0); dueFor = null } }) { Text("Clear") }
            TextButton({ dueFor = null }) { Text("Cancel") } } }) { DatePicker(state) }
    }
}

/** Lend / borrow (new person or more on a loan), or record a repayment. */
@Composable
fun LoanMoveDialog(main: MainViewModel, kind: LoanKind, loan: Loan?, step: LoanStep, onDismiss: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    val accounts by main.accounts.collectAsState()
    val own = accounts.filter { it.isOwnMoney() }
    var person by remember { mutableStateOf(loan?.person ?: "") }
    var amount by remember { mutableStateOf("") }
    var accountId by remember { mutableStateOf(own.firstOrNull { it.kind == "BANK" }?.id ?: own.firstOrNull()?.id) }
    var note by remember { mutableStateOf("") }
    val out = (kind == LoanKind.LENT) == (step == LoanStep.PRINCIPAL)
    val title = when {
        loan == null -> if (kind == LoanKind.LENT) "I lent money" else "I borrowed money"
        step == LoanStep.REPAYMENT -> if (kind == LoanKind.LENT) "${loan.person} paid back" else "I paid ${loan.person} back"
        else -> if (kind == LoanKind.LENT) "Lend ${loan.person} more" else "Borrow more from ${loan.person}"
    }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(title) }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (loan == null) OutlinedTextField(person, { person = it }, label = { Text(if (kind == LoanKind.LENT) "Lent to" else "Borrowed from") }, singleLine = true)
            MoneyField("Amount (₹)", amount, { amount = it })
            Muted(if (out) "Paid from" else "Received into")
            Row(Modifier.horizontalScrollCompat(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                own.forEach { a -> FilterChip(accountId == a.id, { accountId = a.id }, label = { Text(a.name, maxLines = 1) }) }
            }
            OutlinedTextField(note, { note = it }, label = { Text("Note (optional)") }, singleLine = true)
            val p = Money.parseToPaise(amount)
            if (loan != null && p != null) {
                val now = loan.pending.coerceAtLeast(0); val after = if (step == LoanStep.PRINCIPAL) now + p else now - p
                Muted("${loan.person}: ${m(now)} → ${m(after.coerceAtLeast(0))}" + if (after < 0) " (${m(-after)} more than owed)" else "")
            }
            Muted("Loans are transfers: not counted as spending or income.")
        }
    }, confirmButton = {
        TextButton(onClick = {
            val p = Money.parseToPaise(amount); val acct = accountId
            if (p == null || acct == null || (loan == null && person.isBlank())) { Toast.makeText(ctx, "Enter the name, amount and account", Toast.LENGTH_SHORT).show(); return@TextButton }
            scope.launch {
                withContext(Dispatchers.IO) {
                    if (loan == null) main.repo.createLoan(kind, person, p, nowNoon(), acct, note)
                    else main.repo.loanMove(loan.account.id, step, p, nowNoon(), acct, note = note)
                }
                Toast.makeText(ctx, "Saved on the loan", Toast.LENGTH_SHORT).show(); onDismiss()
            }
        }) { Text("Save") }
    }, dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

/** Small horizontal scroll helper for chip rows. */
@Composable
fun Modifier.horizontalScrollCompat(): Modifier = this.then(Modifier.horizontalScroll(androidx.compose.foundation.rememberScrollState()))

/* ================================================================== Edit screen pieces */

/** On an existing transaction: "Part of the loan with Ravi · Unlink", or "Link to a loan". */
@Composable
fun LoanLinkSection(main: MainViewModel, t: TransactionEntity, onChanged: () -> Unit) {
    val scope = rememberCoroutineScope(); val ctx = LocalContext.current
    val loans = rememberLoans(main).filter { !it.closed }
    var suggested by remember(t.id) { mutableStateOf<AccountEntity?>(null) }
    var linked by remember(t.id) { mutableStateOf<AccountEntity?>(null) }
    var canUnlink by remember(t.id) { mutableStateOf(false) }
    var pick by remember { mutableStateOf(false) }
    LaunchedEffect(t.id, t.updatedAt) {
        withContext(Dispatchers.IO) {
            linked = if (t.categoryId == LOAN_CATEGORY) listOfNotNull(t.accountId, t.toAccountId).mapNotNull { main.repo.db.accounts().get(it) }.firstOrNull { it.isLoan() } else null
            canUnlink = linked != null && main.repo.db.audit().all().any { it.transactionId == t.id && it.action == "LINKED_LOAN" }
            suggested = if (linked == null) main.repo.suggestLoan(t) else null
        }
    }
    if (t.status == TxnStatus.REJECTED.name) return
    if (linked == null && loans.isEmpty()) return
    SectionCard(title = "Loan") {
        if (linked != null) {
            Text("Part of the loan with ${linked!!.loanPerson()}.", fontSize = 14.sp)
            if (canUnlink) TextButton(onClick = { scope.launch { val ok = withContext(Dispatchers.IO) { main.repo.unlinkLoan(t.id) }
                Toast.makeText(ctx, if (ok) "Unlinked" else "This link was made in the web app — undo it there", Toast.LENGTH_LONG).show(); if (ok) onChanged() } }) { Text("Unlink from the loan") }
        } else {
            suggested?.let { s ->
                Text(if (s.loanKind() == LoanKind.BORROWED) "Is this a repayment to ${s.loanPerson()}?" else "Is this ${s.loanPerson()} paying you back?", fontSize = 14.sp)
                Button(onClick = { scope.launch { withContext(Dispatchers.IO) { main.repo.linkToLoan(t.id, s.id) }; Toast.makeText(ctx, "Linked — no longer counted as spending or income", Toast.LENGTH_SHORT).show(); onChanged() } }) { Text("Yes, link it") }
            }
            TextButton(onClick = { pick = true }) { Text(if (suggested != null) "Another loan…" else "Link to a loan…") }
        }
    }
    if (pick) AlertDialog(onDismissRequest = { pick = false }, title = { Text("Link to which loan?") }, text = {
        Column { loans.forEach { l -> Text("${l.kind.label} · ${l.person} (${m(l.pending.coerceAtLeast(0))})", Modifier.fillMaxWidth().clickable {
            pick = false; scope.launch { try { withContext(Dispatchers.IO) { main.repo.linkToLoan(t.id, l.account.id) }; onChanged() } catch (e: Exception) { Toast.makeText(ctx, e.message, Toast.LENGTH_LONG).show() } }
        }.padding(vertical = 12.dp)) } }
    }, confirmButton = { TextButton({ pick = false }) { Text("Cancel") } })
}

/** Receipts & bills attached to a transaction. */
@Composable
fun AttachmentsSection(main: MainViewModel, txnId: Long) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    val list by main.repo.db.v5().observeAttachments(txnId).collectAsState(initial = emptyList())
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch { if (withContext(Dispatchers.IO) { Documents.attachToTransaction(ctx, main.repo, txnId, uri) }) Toast.makeText(ctx, "Attached", Toast.LENGTH_SHORT).show() }
    }
    SectionCard(title = "Receipts & bills") {
        list.forEach { a ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(a.name, Modifier.weight(1f).clickable { Documents.openAttachment(ctx, a) }, color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Muted("${(a.sizeBytes / 1024).coerceAtLeast(1)} KB")
                TextButton(onClick = { scope.launch { Documents.deleteAttachment(ctx, main.repo, a) } }) { Text("Remove") }
            }
        }
        TextButton(onClick = { picker.launch("*/*") }) { Text("+ Attach photo or PDF") }
    }
}

/** "Scan a receipt" for new transactions: reads the photo on the phone (ML Kit) and fills the form. */
@Composable
fun rememberReceiptScanner(onResult: (ReceiptParser.Result, android.net.Uri) -> Unit): () -> Unit {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            val text = try { withContext(Dispatchers.IO) { com.prash.kosh.capture.ScreenshotReader.read(ctx, uri) } } catch (e: Exception) { "" }
            val r = ReceiptParser.parse(text)
            Toast.makeText(ctx, r.amountPaise?.let { "Found ${Money.format(it)} — check and save" } ?: "Could not find a total — type the amount", Toast.LENGTH_SHORT).show()
            onResult(r, uri)
        }
    }
    return { launcher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
}

/* ================================================================== Review: duplicates side by side */

@Composable
fun DuplicateCompare(main: MainViewModel, dup: TransactionEntity, onOpen: (Long) -> Unit) {
    val scope = rememberCoroutineScope()
    var orig by remember(dup.id) { mutableStateOf<TransactionEntity?>(null) }
    LaunchedEffect(dup.linkedTxnId) { orig = dup.linkedTxnId?.let { withContext(Dispatchers.IO) { main.repo.db.transactions().get(it) } } }
    val o = orig ?: return
    @Composable fun Col(label: String, t: TransactionEntity, mod: Modifier) = Column(mod.clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceVariant).clickable { onOpen(t.id) }.padding(10.dp)) {
        Muted(label); Text(Money.format(t.amountPaise), fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
        Text(formatDay(t.dateMillis), fontSize = 13.sp); Text(t.merchantName ?: "—", fontSize = 13.sp, maxLines = 1)
        Muted(t.sources.lowercase().replace(",", " + ") + (t.reference?.let { " · ref $it" } ?: ""))
    }
    SectionCard(Modifier.animateContentSize(calm), title = "Possible duplicate") {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Col("New", dup, Modifier.weight(1f)); Col("Already saved", o, Modifier.weight(1f)) }
        Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Button(onClick = { scope.launch { main.repo.confirmDuplicate(dup.id) } }) { Text("Merge") }
            OutlinedButton(onClick = { scope.launch { main.repo.setStatus(dup.id, TxnStatus.POSTED) } }) { Text("Keep both") }
            TextButton(onClick = { scope.launch { main.repo.setStatus(dup.id, TxnStatus.REJECTED) } }) { Text("Discard") }
        }
    }
}

/* ================================================================== Runway, calendar, returns */

@Composable
fun RunwayCard(main: MainViewModel) {
    val count by main.repo.db.transactions().observeChangeKey().collectAsState(initial = "")
    var r by remember { mutableStateOf<Runway?>(null) }
    LaunchedEffect(count) { r = withContext(Dispatchers.IO) { main.repo.runway() } }
    val rw = r ?: return
    SectionCard(title = "Runway") {
        rw.points.forEach { (d, b) -> KeyValue(if (d == 365) "In a year" else "In $d days", m(b), valueColor = if (b < 0) Expense.forTheme() else MaterialTheme.colorScheme.onSurface) }
        Muted("From ${m(rw.start)} today (card dues taken off), recurring bills and income, and about ${m(rw.dailySpend)} a day of other spending (last 90 days)." +
            (rw.zeroInDays?.let { " At this rate money runs short in $it days." } ?: ""))
    }
}

@Composable
fun BillsCalendar(main: MainViewModel) {
    var ym by remember { mutableStateOf(YearMonth.now(IST)) }
    var items by remember { mutableStateOf(emptyList<CalendarItem>()) }
    val rules by main.repo.db.recurring().observeAll().collectAsState(initial = emptyList())
    LaunchedEffect(ym, rules) { items = withContext(Dispatchers.IO) { main.repo.monthCalendar(ym) } }
    var selected by remember { mutableStateOf<LocalDate?>(null) }
    SectionCard(Modifier.animateContentSize(calm), title = "Calendar") {
        MonthSwitcher(ym) { ym = it; selected = null }
        Muted("Going out ${m(items.filter { it.kind != "income" }.sumOf { it.amountPaise })}" + items.filter { it.kind == "income" }.sumOf { it.amountPaise }.let { if (it > 0) " · coming in ${m(it)}" else "" })
        Row(Modifier.padding(top = 6.dp)) { listOf("M", "T", "W", "T", "F", "S", "S").forEach { Text(it, Modifier.weight(1f), fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) } }
        val lead = ym.atDay(1).dayOfWeek.value - 1
        val cells = List(lead) { null } + (1..ym.lengthOfMonth()).map { ym.atDay(it) }
        cells.chunked(7).forEach { week ->
            Row {
                week.forEach { d ->
                    val here = items.filter { it.date == d }
                    val isToday = d == today()
                    Box(Modifier.weight(1f).aspectRatio(1f).padding(2.dp).clip(RoundedCornerShape(8.dp))
                        .then(if (d != null) Modifier.border(1.dp, if (isToday) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp)) else Modifier)
                        .background(if (d != null && d == selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
                        .clickable(enabled = d != null) { selected = d }) {
                        if (d != null) {
                            Text("${d.dayOfMonth}", Modifier.padding(4.dp), fontSize = 11.sp)
                            if (here.isNotEmpty()) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 5.dp).size(6.dp).clip(CircleShape)
                                .background(if (here.any { it.kind == "loan" }) Expense.forTheme() else if (here.all { it.kind == "income" }) Income.forTheme() else MaterialTheme.colorScheme.primary))
                        }
                    }
                }
                repeat(7 - week.size) { Spacer(Modifier.weight(1f)) }
            }
        }
        val shown = selected?.let { s -> items.filter { it.date == s } } ?: items
        shown.forEach { KeyValue("${it.date.dayOfMonth} ${it.date.month.name.take(3).lowercase().replaceFirstChar(Char::uppercase)} · ${it.name}", m(it.amountPaise),
            valueColor = if (it.kind == "income") Income.forTheme() else MaterialTheme.colorScheme.onSurface) }
        if (shown.isEmpty()) Muted("Nothing due${if (selected != null) " that day" else " this month"}.")
    }
}

@Composable
fun ReturnsCard(main: MainViewModel, inv: InvestmentEntity) {
    val entries by main.repo.db.investments().observeEntries(inv.id).collectAsState(initial = emptyList())
    var r by remember { mutableStateOf<InvestmentReturns?>(null) }
    LaunchedEffect(inv, entries) { r = withContext(Dispatchers.IO) { main.repo.investmentReturns(inv) } }
    val x = r ?: return
    if (x.xirr == null && x.cagr == null) return
    fun pct(v: Double?) = v?.let { "%.2f%%".format(it * 100) } ?: "—"
    SectionCard(title = "Return") {
        Row { Figure("XIRR (yearly)", pct(x.xirr), Modifier.weight(1f)); Figure("CAGR", pct(x.cagr), Modifier.weight(1f)) }
        KeyValue("Paid in", m(x.paid)); KeyValue(if (x.toMaturity) "Back at maturity" else "Back so far", m(x.received))
        Muted(if (x.toMaturity) "If held to maturity: your payments so far against the maturity amount you entered. Kosh does not track market values." else "From payments and money received so far.")
    }
}

/* ================================================================== Shared bills */

@Composable
fun SharedGroupsScreen(main: MainViewModel, onBack: () -> Unit, onOpen: (Long) -> Unit) {
    val groups by main.repo.db.v5().observeGroups().collectAsState(initial = emptyList())
    val scope = rememberCoroutineScope()
    var balances by remember { mutableStateOf(emptyMap<Long, Long>()) }
    var adding by remember { mutableStateOf(false) }
    LaunchedEffect(groups) { balances = withContext(Dispatchers.IO) { groups.associate { it.id to (main.repo.groupBalances(it.id)[Shared.ME] ?: 0L) } } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("Shared bills", onBack) }
        item { Muted("Trips, flatmates, dinners: add who paid and how it's split, and Kosh works out who owes whom with the fewest payments.", 13) }
        item { Button(onClick = { adding = true }) { Text("New group") } }
        if (groups.isEmpty()) item { EmptyState("No groups yet.") }
        items(groups, key = { it.id }) { g ->
            val b = balances[g.id] ?: 0
            SectionCard(Modifier.clickable { onOpen(g.id) }) {
                Text(g.name + if (g.archived) " (archived)" else "", fontWeight = FontWeight.SemiBold)
                Muted(Shared.members(g.members).joinToString(", "))
                Text(if (b > 0) "You get back ${m(b)}" else if (b < 0) "You owe ${m(-b)}" else "All settled", fontWeight = FontWeight.Medium,
                    color = if (b > 0) Income.forTheme() else if (b < 0) Expense.forTheme() else MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    if (adding) GroupDialog(null, { adding = false }) { name, others -> scope.launch { main.repo.db.v5().upsertGroup(SharedGroupEntity(name = name, members = (listOf(Shared.ME) + others).joinToString("|"), createdAt = System.currentTimeMillis())); adding = false } }
}

@Composable
private fun GroupDialog(g: SharedGroupEntity?, onDismiss: () -> Unit, onSave: (String, List<String>) -> Unit) {
    var name by remember { mutableStateOf(g?.name ?: "") }
    var others by remember { mutableStateOf(g?.let { Shared.members(it.members).filter { m -> m != Shared.ME }.joinToString(", ") } ?: "") }
    AlertDialog(onDismissRequest = onDismiss, title = { Text(if (g == null) "New group" else "Edit group") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(name, { name = it }, label = { Text("Group name") }, singleLine = true)
            OutlinedTextField(others, { others = it }, label = { Text("Other people (comma separated)") })
        }
    }, confirmButton = { TextButton(enabled = name.isNotBlank() && others.isNotBlank(), onClick = {
        onSave(name.trim(), others.split(',').map { it.trim() }.filter { it.isNotEmpty() && !it.equals("you", true) }.distinct())
    }) { Text("Save") } }, dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

@Composable
fun SharedGroupScreen(main: MainViewModel, groupId: Long, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val groups by main.repo.db.v5().observeGroups().collectAsState(initial = emptyList())
    val g = groups.firstOrNull { it.id == groupId } ?: return
    val entries by main.repo.db.v5().observeEntries(groupId).collectAsState(initial = emptyList())
    val members = Shared.members(g.members)
    val net = Shared.balances(entries.map { it.toEngine() }, members)
    val plan = Shared.settlePlan(net)
    var adding by remember { mutableStateOf<Boolean?>(null) } // true = settle-up, false = bill
    var editing by remember { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader(g.name, onBack) }
        item {
            SectionCard {
                members.forEach { mbr -> val v = net[mbr] ?: 0
                    KeyValue(mbr, if (v == 0L) "Settled" else (if (v > 0) "gets back " else "owes ") + m(kotlin.math.abs(v)),
                        valueColor = if (v > 0) Income.forTheme() else if (v < 0) Expense.forTheme() else MaterialTheme.colorScheme.onSurfaceVariant) }
            }
        }
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { adding = false }) { Text("Add bill") }
                OutlinedButton(onClick = { adding = true }) { Text("Settle up") }
                TextButton(onClick = { editing = true }) { Text("Edit") }
            }
        }
        item {
            SectionCard(title = "To settle everything") {
                if (plan.isEmpty()) Muted("Everyone is square.")
                plan.forEach { p ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("${p.from} pays ${p.to}", Modifier.weight(1f)); Text(m(p.amountPaise))
                        TextButton(onClick = { scope.launch { main.repo.db.v5().upsertEntry(SharedEntryEntity(groupId = g.id, dateMillis = System.currentTimeMillis(), description = "Settle up",
                            paidBy = p.from, amountPaise = p.amountPaise, shares = "{}", isSettlement = true, settleTo = p.to, createdAt = System.currentTimeMillis())) } }) { Text("Paid") }
                    }
                }
            }
        }
        items(entries, key = { it.id }) { e ->
            Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(if (e.isSettlement) "${e.paidBy} paid ${e.settleTo}" else e.description, fontWeight = FontWeight.Medium)
                    Muted(formatDay(e.dateMillis) + if (!e.isSettlement) " · ${e.paidBy} paid · " + Shared.parseShares(e.shares).entries.joinToString(", ") { "${it.key} ${m(it.value)}" } else "")
                }
                Text(m(e.amountPaise))
                TextButton(onClick = { scope.launch { main.repo.db.v5().deleteEntry(e.id) } }) { Text("✕") }
            }
            HorizontalDivider()
        }
    }
    adding?.let { settle -> SharedEntryDialog(g, members, settle, { adding = null }) { e -> scope.launch { main.repo.db.v5().upsertEntry(e); adding = null } } }
    if (editing) GroupDialog(g, { editing = false }) { name, others -> scope.launch { main.repo.db.v5().upsertGroup(g.copy(name = name, members = (listOf(Shared.ME) + others).joinToString("|"))); editing = false } }
}

@Composable
private fun SharedEntryDialog(g: SharedGroupEntity, members: List<String>, settle: Boolean, onDismiss: () -> Unit, onSave: (SharedEntryEntity) -> Unit) {
    var desc by remember { mutableStateOf("") }; var amount by remember { mutableStateOf("") }
    var paidBy by remember { mutableStateOf(Shared.ME) }; var to by remember { mutableStateOf(members.firstOrNull { it != Shared.ME } ?: Shared.ME) }
    val inSplit = remember { mutableStateListOf<String>().apply { addAll(members) } }
    val total = Money.parseToPaise(amount) ?: 0
    AlertDialog(onDismissRequest = onDismiss, title = { Text(if (settle) "Record a settle-up" else "Add a bill") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (!settle) OutlinedTextField(desc, { desc = it }, label = { Text("What for") }, singleLine = true)
            MoneyField("Amount (₹)", amount, { amount = it })
            Muted(if (settle) "Who paid" else "Paid by")
            Row(Modifier.horizontalScrollCompat(), horizontalArrangement = Arrangement.spacedBy(6.dp)) { members.forEach { mbr -> FilterChip(paidBy == mbr, { paidBy = mbr }, label = { Text(mbr) }) } }
            if (settle) { Muted("To"); Row(Modifier.horizontalScrollCompat(), horizontalArrangement = Arrangement.spacedBy(6.dp)) { members.forEach { mbr -> FilterChip(to == mbr, { to = mbr }, label = { Text(mbr) }) } } }
            else {
                Muted("Split equally between")
                Row(Modifier.horizontalScrollCompat(), horizontalArrangement = Arrangement.spacedBy(6.dp)) { members.forEach { mbr -> FilterChip(mbr in inSplit, { if (mbr in inSplit) inSplit.remove(mbr) else inSplit.add(mbr) }, label = { Text(mbr) }) } }
                if (total > 0 && inSplit.isNotEmpty()) Muted(Shared.equalShares(inSplit.toList(), total).entries.joinToString(", ") { "${it.key} ${Money.format(it.value)}" })
            }
        }
    }, confirmButton = { TextButton(enabled = total > 0 && (if (settle) paidBy != to else desc.isNotBlank() && inSplit.isNotEmpty()), onClick = {
        val now = System.currentTimeMillis()
        onSave(SharedEntryEntity(groupId = g.id, dateMillis = now, description = if (settle) "Settle up" else desc.trim(), paidBy = paidBy, amountPaise = total,
            shares = if (settle) "{}" else Shared.sharesJson(Shared.equalShares(inSplit.toList(), total)), isSettlement = settle, settleTo = if (settle) to else null, createdAt = now))
    }) { Text("Save") } }, dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

/* ================================================================== Tax export */

@Composable
fun TaxExportScreen(main: MainViewModel, onBack: () -> Unit) {
    val ctx = LocalContext.current; val scope = rememberCoroutineScope()
    val fyNow = Metrics.fyStartYear(today())
    var fy by remember { mutableStateOf(fyNow) }
    var onlyDeductible by remember { mutableStateOf(true) }
    var totals by remember { mutableStateOf(emptyList<Pair<String, Long>>()) }
    LaunchedEffect(fy) {
        totals = withContext(Dispatchers.IO) {
            val months = Metrics.fyMonths(fy); val from = months.first().startMillis(); val to = months.last().endMillis()
            val sec = main.repo.taxSectionLookup()
            main.repo.db.transactions().all().filter { it.status == TxnStatus.POSTED.name && it.dateMillis in from..to && it.type != "TRANSFER" && it.type != "INCOME" }
                .mapNotNull { t -> sec(t.categoryId)?.let { it to t.amountPaise } }.groupBy({ it.first }, { it.second }).map { it.key to it.value.sum() }.sortedBy { it.first }
        }
    }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        if (uri != null) scope.launch {
            val csv = withContext(Dispatchers.IO) { main.repo.taxCsv(fy, onlyDeductible) }
            withContext(Dispatchers.IO) { ctx.contentResolver.openOutputStream(uri)?.use { it.write(csv.toByteArray()) } }
            Toast.makeText(ctx, "Saved", Toast.LENGTH_SHORT).show()
        }
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("Tax export", onBack) }
        item { Muted("A CSV of the financial year for your CA: date, category, payee, amount and the tax section (80C LIC/life insurance, 80D health insurance, HRA rent…). Change a category's section under More › Categories.", 13) }
        item { Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { (fyNow - 2..fyNow).forEach { y -> FilterChip(fy == y, { fy = y }, label = { Text(Metrics.fyLabel(y)) }) } } }
        item { SectionCard(title = "By section") { if (totals.isEmpty()) Muted("No payments under a tax section in this year."); totals.forEach { KeyValue(it.first, m(it.second)) } } }
        item { Row(verticalAlignment = Alignment.CenterVertically) { Switch(onlyDeductible, { onlyDeductible = it }); Text("  Only payments with a tax section", fontSize = 14.sp) } }
        item { Button(onClick = { save.launch("kosh-tax-${Metrics.fyLabel(fy).replace(" ", "")}.csv") }) { Text("Save CSV") } }
        item { Muted("Kosh lists what it saw; check limits and proofs with your CA.") }
    }
}

/** Tax section picker used in the category editor (saved straight away). */
@Composable
fun TaxSectionRow(main: MainViewModel, categoryId: String) {
    val scope = rememberCoroutineScope()
    val own by main.repo.db.v5().observeTaxSections().collectAsState(initial = emptyList())
    val cur = own.firstOrNull { it.categoryId == categoryId }
    var open by remember { mutableStateOf(false) }
    val label = when { cur == null -> Tax.DEFAULTS[categoryId]?.let { "Suggested: $it" } ?: "Same as main category / none"; cur.section.isEmpty() -> "Not deductible"; else -> cur.section }
    Box {
        Text("Tax section: $label", Modifier.clickable { open = true }.padding(vertical = 6.dp), color = MaterialTheme.colorScheme.primary, fontSize = 14.sp)
        DropdownMenu(open, { open = false }) {
            DropdownMenuItem(text = { Text("Default") }, onClick = { scope.launch { main.repo.db.v5().deleteTax(categoryId) }; open = false })
            DropdownMenuItem(text = { Text("Not deductible") }, onClick = { scope.launch { main.repo.db.v5().upsertTax(CategoryTaxEntity(categoryId, "")) }; open = false })
            Tax.SECTIONS.forEach { s -> DropdownMenuItem(text = { Text(s) }, onClick = { scope.launch { main.repo.db.v5().upsertTax(CategoryTaxEntity(categoryId, s)) }; open = false }) }
        }
    }
}

/* ================================================================== Recovery phrase */

@Composable
fun RecoveryPhraseCard() {
    val ctx = LocalContext.current; val app = KoshApp.get(ctx)
    val status by app.sync.status.collectAsState()
    var shown by remember { mutableStateOf<String?>(null) }
    if (!status.enabled) return
    SectionCard(title = "Recovery phrase") {
        Muted("Your sync key as 24 words. With them you can connect a new phone or browser without the passphrase. Anyone with them can read your Kosh data: write them on paper, never in a chat or email.", 13)
        val words = shown
        if (words == null) OutlinedButton(onClick = { shown = app.sync.recoveryPhrase() }, modifier = Modifier.padding(top = 8.dp)) { Text("Show recovery phrase") }
        else {
            Column(Modifier.padding(top = 8.dp)) {
                words.split(' ').chunked(3).forEachIndexed { row, ws ->
                    Row { ws.forEachIndexed { i, w -> Text("${row * 3 + i + 1}. $w", Modifier.weight(1f), fontFamily = FontFamily.Monospace, fontSize = 14.sp) } }
                }
            }
            TextButton(onClick = { shown = null }) { Text("Hide") }
        }
    }
}

@Composable
fun RecoveryJoinDialog(onDismiss: () -> Unit, onOk: (String) -> Unit) {
    var words by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = onDismiss, title = { Text("Use recovery phrase") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Muted("Type the 24 words in order, separated by spaces.", 13)
            OutlinedTextField(words, { words = it }, minLines = 3, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii))
        }
    }, confirmButton = { TextButton(enabled = words.trim().split(Regex("\\s+")).size == 24, onClick = { onOk(words) }) { Text("Connect") } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

/* ================================================================== Debit cards */

@Composable
fun DebitCardsSection(main: MainViewModel) {
    val accounts by main.accounts.collectAsState()
    val scope = rememberCoroutineScope()
    val cards = accounts.filter { it.isDebitCard() }
    val banks = accounts.filter { it.kind == "BANK" }
    var editing by remember { mutableStateOf<AccountEntity?>(null) }
    var links by remember { mutableStateOf(emptyMap<Long, String>()) }
    LaunchedEffect(cards) { links = withContext(Dispatchers.IO) { cards.associate { c -> c.id to (main.repo.spendAccount(c.id)?.takeIf { !it.isDebitCard() }?.name ?: "not linked") } } }
    SectionCard(title = "Debit cards") {
        Muted("A debit card spends from its bank account: card payments reduce that account's balance.", 13)
        cards.forEach { c -> KeyValue(c.name + (c.last4?.let { " ••$it" } ?: ""), "→ " + (links[c.id] ?: "…")); TextButton(onClick = { editing = c }) { Text("Edit ${c.name}") } }
        if (banks.isNotEmpty()) TextButton(onClick = { editing = AccountEntity(name = "", kind = "WALLET") }) { Text("+ Add debit card") }
    }
    editing?.let { e ->
        var name by remember { mutableStateOf(e.name) }; var last4 by remember { mutableStateOf(e.last4 ?: "") }
        var bank by remember { mutableStateOf(banks.firstOrNull()?.id) }
        AlertDialog(onDismissRequest = { editing = null }, title = { Text(if (e.id == 0L) "Add debit card" else "Edit debit card") }, text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(name, { name = it }, label = { Text("Name, e.g. HDFC debit") }, singleLine = true)
                OutlinedTextField(last4, { last4 = it.filter(Char::isDigit).take(4) }, label = { Text("Last 4 digits (optional)") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                Muted("Linked bank account")
                Row(Modifier.horizontalScrollCompat(), horizontalArrangement = Arrangement.spacedBy(6.dp)) { banks.forEach { b -> FilterChip(bank == b.id, { bank = b.id }, label = { Text(b.name) }) } }
            }
        }, confirmButton = { TextButton(enabled = name.isNotBlank() && bank != null, onClick = { scope.launch { withContext(Dispatchers.IO) { main.repo.saveDebitCard(e.id, name, last4, bank!!) }; editing = null } }) { Text("Save") } },
            dismissButton = { Row { if (e.id != 0L) TextButton({ scope.launch { main.repo.db.accounts().update(e.copy(archived = true)); editing = null } }) { Text("Remove") }
                TextButton({ editing = null }) { Text("Cancel") } } })
    }
}
