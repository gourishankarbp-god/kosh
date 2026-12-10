package com.prash.kosh.ui.screens

import android.app.Activity
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prash.kosh.KoshApp
import com.prash.kosh.ai.AiAgents
import com.prash.kosh.ai.AiSuggestion
import com.prash.kosh.data.ArchiveIndexEntity
import com.prash.kosh.data.IngestOutcome
import com.prash.kosh.engine.CaptureSource
import com.prash.kosh.engine.Money
import com.prash.kosh.engine.RawInput
import com.prash.kosh.engine.StatementParser
import com.prash.kosh.sync.GoogleAuth
import com.prash.kosh.sync.SyncCrypto
import com.prash.kosh.sync.SyncEngine
import com.prash.kosh.ui.MainViewModel
import com.prash.kosh.ui.components.EmptyState
import com.prash.kosh.ui.components.SectionCard
import com.prash.kosh.ui.components.formatDay
import com.prash.kosh.ui.components.formatDayTime
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.time.YearMonth

private fun errText(e: Throwable) = when (e) {
    is SyncCrypto.WrongPassphrase -> "That passphrase does not match the one used on your other device."
    is com.prash.kosh.sync.AuthRequired -> "Google sign-in is needed. Tap Connect Google Drive."
    is java.net.UnknownHostException -> "No internet connection."
    else -> e.message ?: e.javaClass.simpleName
}

/* ------------------------------------------------------------------ sync */

@Composable
fun SyncScreen(main: MainViewModel, onBack: () -> Unit, onOpenArchive: (String) -> Unit) {
    val ctx = LocalContext.current
    val app = KoshApp.get(ctx)
    val scope = rememberCoroutineScope()
    val status by app.sync.status.collectAsState()
    val archive by app.db.extras().observeArchive().collectAsState(initial = emptyList())
    val pending by app.db.sync().observeOutboxCount().collectAsState(initial = 0)
    var askPass by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var confirmOff by remember { mutableStateOf(false) }

    val consent = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { r ->
        val token = GoogleAuth.tokenFromResult(ctx as Activity, r.data)
        if (token != null) { app.sync.useToken(token); askPass = true } else message = "Google access was not granted."
    }

    fun connect() {
        scope.launch {
            busy = true
            try {
                val (token, intent) = GoogleAuth.begin(ctx as Activity)
                if (token != null) { app.sync.useToken(token); askPass = true }
                else intent?.let { consent.launch(IntentSenderRequest.Builder(it.intentSender).build()) }
            } catch (e: Exception) { message = "Could not start Google sign-in: ${errText(e)}" }
            busy = false
        }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("Sync & archive", onBack) }
        item {
            SectionCard(title = "Google Drive sync") {
                Text("Keeps this phone and the Kosh web app in step through a hidden Kosh folder in your Google Drive. " +
                    "Everything is encrypted on the device with your sync passphrase before upload; Google cannot read it, and Kosh cannot see the rest of your Drive.", fontSize = 13.sp)
                if (!status.enabled) {
                    Button(onClick = ::connect, enabled = !busy, modifier = Modifier.padding(top = 10.dp)) { Text("Connect Google Drive") }
                } else {
                    Text(if (status.running) "Syncing…" else "Last synced: " + (if (status.lastSyncAt > 0) formatDayTime(status.lastSyncAt) else "never"),
                        Modifier.padding(top = 8.dp), fontWeight = FontWeight.SemiBold)
                    if (pending > 0) Text("$pending local change(s) waiting to upload", fontSize = 13.sp)
                    status.error?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 13.sp) }
                    Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(enabled = !status.running, onClick = {
                            scope.launch {
                                try { val r = withContext(Dispatchers.IO) { app.sync.syncNow() }; message = "Sent ${r?.pushed ?: 0}, received ${r?.pulled ?: 0} change(s)." }
                                catch (e: com.prash.kosh.sync.AuthRequired) { connect() }
                                catch (e: Exception) { message = errText(e) }
                            }
                        }) { Text("Sync now") }
                        OutlinedButton(onClick = { confirmOff = true }) { Text("Turn off") }
                    }
                }
                if (busy) CircularProgressIndicator(Modifier.padding(top = 8.dp))
                message?.let { Text(it, Modifier.padding(top = 8.dp), fontSize = 13.sp) }
            }
        }
        item { RecoveryPhraseCard() }
        item {
            SectionCard(title = "Battery") {
                Text("Uploads happen once, about two minutes after your last change, and only with internet. " +
                    "New data from your other devices is fetched when you open Kosh and every 6 hours when the battery is not low. " +
                    "Archiving and clean-up run weekly, only while charging.", fontSize = 13.sp)
            }
        }
        item {
            SectionCard(title = "Older than 12 months") {
                Text("Kosh keeps the last 12 months on this phone. Older months move to your Drive (encrypted) while charging; " +
                    "their totals stay here, so yearly insights still work. Open a month to fetch its transactions from Drive.", fontSize = 13.sp)
                if (status.enabled) OutlinedButton(modifier = Modifier.padding(top = 8.dp), onClick = {
                    scope.launch {
                        busy = true
                        message = try { val m = withContext(Dispatchers.IO) { app.sync.archive() }; if (m.isEmpty()) "Nothing older than 12 months." else "Archived ${m.joinToString()}." }
                        catch (e: Exception) { errText(e) }
                        busy = false
                    }
                }) { Text("Archive now") }
            }
        }
        if (archive.isEmpty()) item { EmptyState("No archived months yet.") }
        items(archive, key = { it.month }) { a -> ArchiveRow(a) { onOpenArchive(a.month) } }
    }

    var askPhrase by remember { mutableStateOf(false) }
    if (askPhrase) RecoveryJoinDialog(onDismiss = { askPhrase = false }) { words ->
        askPhrase = false
        scope.launch {
            busy = true
            message = try { withContext(Dispatchers.IO) { app.sync.setupWithPhrase(words) }; "Connected to your existing Kosh data." }
            catch (e: com.prash.kosh.engine.RecoveryPhrase.InvalidPhrase) { e.message } catch (e: Exception) { errText(e) }
            busy = false
        }
    }
    if (askPass) PassphraseDialog(onDismiss = { askPass = false }, onPhrase = { askPass = false; askPhrase = true }) { pass ->
        askPass = false
        scope.launch {
            busy = true
            message = try {
                when (withContext(Dispatchers.IO) { app.sync.setup(pass) }) {
                    SyncEngine.SetupResult.CreatedNew -> "Sync is on. Use the same passphrase in the web app."
                    SyncEngine.SetupResult.JoinedExisting -> "Connected to your existing Kosh data."
                }
            } catch (e: Exception) { errText(e) }
            busy = false
        }
    }
    if (confirmOff) AlertDialog(onDismissRequest = { confirmOff = false },
        title = { Text("Turn off sync on this phone?") },
        text = { Text("Your data stays on this phone and in Drive. You can connect again later with the same passphrase.") },
        confirmButton = { TextButton({ confirmOff = false; scope.launch { app.sync.disconnect(); message = "Sync is off." } }) { Text("Turn off") } },
        dismissButton = { TextButton({ confirmOff = false }) { Text("Cancel") } })
}

/** Step 2 of the CSV import: which column is which (same as the web import wizard). */
@Composable
private fun ColumnMapDialog(grid: List<List<String>>, start: StatementParser.Mapping, onDismiss: () -> Unit, onOk: (StatementParser.Mapping) -> Unit) {
    var m by remember { mutableStateOf(start) }
    val names = (grid.getOrNull(m.headerRow) ?: emptyList()).let { h -> (0 until (grid.take(50).maxOfOrNull { it.size } ?: 0)).map { i -> h.getOrNull(i)?.trim()?.ifEmpty { null } ?: "Column ${i + 1}" } }
    @Composable fun pick(label: String, value: Int, set: (Int) -> Unit) {
        var open by remember { mutableStateOf(false) }
        Box { Text("$label: ${names.getOrNull(value) ?: "— none —"}", Modifier.fillMaxWidth().clickable { open = true }.padding(vertical = 8.dp), fontSize = 14.sp)
            DropdownMenu(open, { open = false }) {
                DropdownMenuItem(text = { Text("— none —") }, onClick = { set(-1); open = false })
                names.forEachIndexed { i, n -> DropdownMenuItem(text = { Text(n) }, onClick = { set(i); open = false }) }
            } }
    }
    AlertDialog(onDismissRequest = onDismiss, title = { Text("Choose the columns") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text("Header row: ${m.headerRow + 1}", fontSize = 13.sp)
            Row { TextButton({ m = m.copy(headerRow = (m.headerRow - 1).coerceAtLeast(0)) }) { Text("↑") }; TextButton({ m = m.copy(headerRow = (m.headerRow + 1).coerceAtMost(grid.size - 1)) }) { Text("↓") } }
            Text(grid.getOrNull(m.headerRow)?.joinToString(" | ")?.take(120) ?: "", fontSize = 11.sp)
            pick("Date *", m.date) { m = m.copy(date = it) }
            pick("Description *", m.desc) { m = m.copy(desc = it) }
            pick("Debit (money out)", m.debit) { m = m.copy(debit = it) }
            pick("Credit (money in)", m.credit) { m = m.copy(credit = it) }
            pick("Single amount column", m.amount) { m = m.copy(amount = it) }
            pick("Dr/Cr column", m.drcr) { m = m.copy(drcr = it) }
            pick("Reference no.", m.ref) { m = m.copy(ref = it) }
            Text("Rows read: ${StatementParser.applyMapping(grid, m).size}", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
        }
    }, confirmButton = { TextButton(enabled = m.date >= 0 && m.desc >= 0, onClick = { onOk(m) }) { Text("Use these") } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

@Composable
private fun ArchiveRow(a: ArchiveIndexEntity, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(YearMonth.parse(a.month).let { "${it.month.name.lowercase().replaceFirstChar(Char::uppercase)} ${it.year}" }, fontWeight = FontWeight.Medium)
            Text("${a.transactionCount} transactions · in ${Money.compact(a.income)} · out ${Money.compact(a.expense)}", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text("View", color = MaterialTheme.colorScheme.primary)
    }
    HorizontalDivider()
}

@Composable
fun PassphraseDialog(onDismiss: () -> Unit, onPhrase: (() -> Unit)? = null, onOk: (String) -> Unit) {
    var a by remember { mutableStateOf("") }
    var b by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = onDismiss,
        title = { Text("Sync passphrase") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("First device: choose a passphrase (at least 10 characters). Other devices: enter the same one. " +
                    "It is never uploaded and cannot be recovered — write it down somewhere safe.", fontSize = 13.sp)
                OutlinedTextField(a, { a = it }, label = { Text("Passphrase") }, singleLine = true, visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                OutlinedTextField(b, { b = it }, label = { Text("Repeat") }, singleLine = true, visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                if (onPhrase != null) TextButton(onClick = onPhrase) { Text("Forgot it? Use your 24-word recovery phrase") }
            }
        },
        confirmButton = { TextButton(enabled = a.length >= 10 && a == b, onClick = { onOk(a) }) { Text("Continue") } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

/** An archived month, read from Drive on request (nothing is written back to the phone). */
@Composable
fun ArchiveMonthScreen(month: String, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val app = KoshApp.get(ctx)
    var rows by remember { mutableStateOf<List<Triple<Long, String, Pair<String, Long>>>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(month) {
        try {
            rows = withContext(Dispatchers.IO) {
                app.sync.fetchArchive(month).filter { it["t"]?.jsonPrimitive?.content == "transactions" }.mapNotNull { rec ->
                    val r = rec["r"]?.jsonObject ?: return@mapNotNull null
                    val date = r["dateMillis"]?.jsonPrimitive?.longOrNull ?: 0
                    val name = r["merchantName"]?.jsonPrimitive?.content?.takeIf { it != "null" } ?: r["categoryId"]?.jsonPrimitive?.content ?: "—"
                    Triple(date, name, (r["type"]?.jsonPrimitive?.content ?: "") to (r["amountPaise"]?.jsonPrimitive?.longOrNull ?: 0))
                }.sortedBy { it.first }
            }
        } catch (e: Exception) { error = errText(e) }
    }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp)) {
        item { ScreenHeader("Archive · $month", onBack) }
        item { Text("Fetched from your Google Drive. Read-only.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp)) }
        error?.let { e -> item { Text(e, color = MaterialTheme.colorScheme.error) } }
        if (rows == null && error == null) item { CircularProgressIndicator() }
        items(rows.orEmpty()) { (d, name, ta) ->
            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Column(Modifier.weight(1f)) { Text(name, fontWeight = FontWeight.Medium); Text("${formatDay(d)} · ${ta.first.lowercase()}", fontSize = 12.sp) }
                Text(Money.format(ta.second))
            }
            HorizontalDivider()
        }
    }
}

/* ------------------------------------------------------------------ AI assistant */

@Composable
fun AssistantScreen(main: MainViewModel, onBack: (() -> Unit)?, onOpen: (String) -> Unit = {}, onOpenTxn: (Long) -> Unit = {}) {
    val ctx = LocalContext.current
    val app = KoshApp.get(ctx)
    val ai = app.ai
    val rt = ai.runtime
    val scope = rememberCoroutineScope()
    val st by ai.local.state.collectAsState()
    var q by remember { mutableStateOf("") }
    val chat = remember { mutableStateListOf<Triple<Boolean, String, String>>() } // (me, text, footer)
    var busy by remember { mutableStateOf<String?>(null) }
    var findings by remember { mutableStateOf<List<com.prash.kosh.ai.Finding>?>(null) }
    @Suppress("UNUSED_VARIABLE") var findingLines by remember { mutableStateOf<List<String>>(emptyList()) }
    var note by remember { mutableStateOf<String?>(null) }
    var suggestions by remember { mutableStateOf<List<com.prash.kosh.ai.AiSuggestion>>(emptyList()) }
    var summary by remember { mutableStateOf<String?>(null) }
    var unknown by remember { mutableStateOf(0) }
    var downloaded by remember { mutableStateOf(rt?.isDownloaded() == true) }
    LaunchedEffect(st) { unknown = withContext(Dispatchers.IO) { ai.unknownMessages().size }; downloaded = rt?.isDownloaded() == true }
    val ready = st is com.prash.kosh.ai.LlmState.Ready
    fun send(text: String) {
        if (text.isBlank() || busy != null) return
        chat += Triple(true, text, ""); q = ""; busy = "ask"
        scope.launch {
            val r = try { withContext(Dispatchers.IO) { ai.ask(text) } } catch (e: Exception) { com.prash.kosh.ai.QaResult("Sorry — ${e.message}", emptyList(), true) }
            chat += Triple(false, r.answer, (if (r.local) "Rules" else "On-device model") + if (r.tools.isNotEmpty()) " · looked up: " + r.tools.distinct().joinToString() else "")
            busy = null
        }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { ScreenHeader("AI assistant", onBack) }
        item { IntelligenceSection(main, onOpen, onOpenTxn) { findingLines = it } }
        item {
            SectionCard(title = "On-device AI (free, private)") {
                Text("Runs an open model on this phone. Nothing you ask or store is sent to any AI service, and there is no key or cost.", fontSize = 13.sp)
                when (val s = st) {
                    is com.prash.kosh.ai.LlmState.Downloading -> { LinearProgressIndicator(progress = { s.progress }, Modifier.fillMaxWidth().padding(vertical = 8.dp)); Text("Downloading ${(s.progress * 100).toInt()}%", fontSize = 13.sp)
                        TextButton({ rt?.cancel() }) { Text("Pause") } }
                    is com.prash.kosh.ai.LlmState.Initializing -> Text("Starting the model…", Modifier.padding(top = 8.dp))
                    is com.prash.kosh.ai.LlmState.Ready -> Text("Ready: ${s.model}", Modifier.padding(top = 8.dp), fontWeight = FontWeight.SemiBold)
                    is com.prash.kosh.ai.LlmState.Error -> Text(s.msg, Modifier.padding(top = 8.dp), color = MaterialTheme.colorScheme.error, fontSize = 13.sp)
                    is com.prash.kosh.ai.LlmState.Unsupported -> Text(s.reason, Modifier.padding(top = 8.dp), fontSize = 13.sp)
                    else -> Text(if (downloaded) "Downloaded — not running." else "No model yet: answers come from built-in rules.", Modifier.padding(top = 8.dp), fontSize = 13.sp)
                }
                val spec = com.prash.kosh.ai.LiteRtProvider.MODELS.first()
                Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    when {
                        ready -> OutlinedButton({ scope.launch { rt?.stop() } }) { Text("Stop") }
                        downloaded -> Button({ scope.launch { rt?.start() } }, enabled = st !is com.prash.kosh.ai.LlmState.Initializing) { Text("Start") }
                        st !is com.prash.kosh.ai.LlmState.Downloading -> Button({ scope.launch { rt?.download() } }) { Text("Download (${spec.sizeMb / 1000.0} GB)") }
                    }
                    if (downloaded) TextButton({ scope.launch { rt?.delete(); downloaded = false } }) { Text("Delete model") }
                }
                Text("${spec.label}: ${spec.note} Downloads only on Wi-Fi. The model runs only while this is on; tap Stop to free memory.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        item {
            SectionCard(title = "Ask about your money") {
                chat.forEach { (me, text, foot) ->
                    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalAlignment = if (me) Alignment.End else Alignment.Start) {
                        Text(text, Modifier.background(if (me) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(14.dp)).padding(10.dp),
                            color = if (me) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface, fontSize = 14.sp)
                        if (foot.isNotEmpty()) Text(foot, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (busy == "ask") Text("Thinking…", fontSize = 13.sp)
                listOf("Compare my food spend this month vs last month", "What bills are due in the next 15 days?", "What are my balances?").forEach { s ->
                    TextButton({ send(s) }) { Text(s, fontSize = 13.sp) }
                }
                OutlinedTextField(q, { q = it }, Modifier.fillMaxWidth(), label = { Text("Your question") }, singleLine = true)
                Button({ send(q) }, enabled = q.isNotBlank() && busy == null, modifier = Modifier.padding(top = 6.dp)) { Text("Ask") }
            }
        }
        item {
            SectionCard(title = "Subscriptions & unusual spending") {
                Text("Double charges, subscriptions that got dearer, categories well above their usual level.", fontSize = 13.sp)
                OutlinedButton({ busy = "audit"; scope.launch { val f = withContext(Dispatchers.IO) { ai.audit() }; findings = f; note = if (ready) withContext(Dispatchers.IO) { ai.auditNote(f) } else null; busy = null } },
                    enabled = busy == null, modifier = Modifier.padding(top = 6.dp)) { Text(if (busy == "audit") "Checking…" else "Check now") }
                findings?.let { f -> if (f.isEmpty()) Text("Nothing unusual found.", fontSize = 13.sp)
                    f.forEach { x -> Column(Modifier.padding(vertical = 4.dp)) { Text(x.title, fontWeight = FontWeight.Medium); Text(x.detail, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) } } }
                note?.let { Text(it, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp)) }
            }
        }
        item {
            SectionCard(title = "Monthly summary") {
                OutlinedButton({ busy = "sum"; scope.launch { summary = withContext(Dispatchers.IO) { ai.monthlySummary(force = true).text }; busy = null } }, enabled = busy == null) { Text("Write last month's summary") }
                summary?.let { Text(it, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp)) }
            }
        }
        item {
            SectionCard(title = "Messages the rules could not read") {
                Text("$unknown skipped message(s) mention an amount. The on-device model suggests payee and category; the amount comes from the message, and everything waits in Review.", fontSize = 13.sp)
                OutlinedButton({ busy = "read"; scope.launch { suggestions = withContext(Dispatchers.IO) { ai.readUnknown() }; busy = null
                    if (suggestions.isEmpty()) Toast.makeText(ctx, "No transactions found in those messages", Toast.LENGTH_SHORT).show() } },
                    enabled = ready && unknown > 0 && busy == null, modifier = Modifier.padding(top = 6.dp)) { Text(if (busy == "read") "Reading…" else "Read them") }
                suggestions.forEach { s -> Text("${formatDay(s.dateMillis)} · ${s.merchant ?: "—"} · ${Money.format(s.amountPaise)}", fontSize = 13.sp) }
                if (suggestions.isNotEmpty()) Button({ scope.launch { val n = withContext(Dispatchers.IO) { ai.saveSuggestions(suggestions) }; suggestions = emptyList(); Toast.makeText(ctx, "$n sent to Review", Toast.LENGTH_SHORT).show() } }) { Text("Send to Review") }
            }
        }
    }
}

/* ------------------------------------------------------------------ screenshot + statement import (shown inside Capture) */

@Composable
fun ImportExtrasSection() {
    val ctx = LocalContext.current
    val app = KoshApp.get(ctx)
    val scope = rememberCoroutineScope()
    var result by remember { mutableStateOf<String?>(null) }
    var pendingCsv by remember { mutableStateOf<List<StatementParser.Row>?>(null) }
    var mapGrid by remember { mutableStateOf<List<List<String>>?>(null) }
    var mapping by remember { mutableStateOf<StatementParser.Mapping?>(null) }
    val accounts by app.db.accounts().observeAll().collectAsState(initial = emptyList())

    val pickImage = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri: Uri? ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            result = "Reading screenshot…"
            result = try {
                val text = withContext(Dispatchers.IO) { com.prash.kosh.capture.ScreenshotReader.read(ctx, uri) }
                if (text.isBlank()) "No text found in that image." else {
                    val o = withContext(Dispatchers.IO) { app.repo.ingest(RawInput(CaptureSource.SHARED, "SCREENSHOT", text, System.currentTimeMillis())) }
                    when (o) {
                        IngestOutcome.POSTED, IngestOutcome.PENDING -> "Saved a transaction from the screenshot."
                        IngestOutcome.NEEDS_REVIEW, IngestOutcome.SUSPECTED_DUPLICATE -> "Found a transaction — check it in Review."
                        IngestOutcome.MERGED -> "Matched a transaction already recorded."
                        IngestOutcome.ALREADY_SEEN -> "This screenshot was already read."
                        IngestOutcome.IGNORED -> "No payment found by the rules. Try AI assistant → Read with AI."
                    }
                }
            } catch (e: Exception) { "Could not read the image: ${e.message}" }
        }
    }
    val pickCsv = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            val g = withContext(Dispatchers.IO) { ctx.contentResolver.openInputStream(uri)?.use { StatementParser.grid(it.reader().readText()) }.orEmpty() }
            val guess = StatementParser.guessMapping(g)
            val rows = guess?.let { StatementParser.applyMapping(g, it) }.orEmpty()
            if (g.isEmpty()) result = "This file is empty."
            else if (rows.isEmpty()) { mapGrid = g; mapping = guess ?: StatementParser.Mapping(0, -1, -1) }
            else { pendingCsv = rows; mapGrid = g; mapping = guess }
        }
    }

    SectionCard(title = "Screenshot of a payment") {
        Text("Pick a screenshot (UPI receipt, card alert, bill). Text is read on this phone by Google ML Kit — the image never leaves the device.", fontSize = 13.sp)
        OutlinedButton(modifier = Modifier.padding(top = 8.dp), onClick = { pickImage.launch("image/*") }) { Text("Choose screenshot") }
    }
    SectionCard(title = "Bank or card statement (CSV)") {
        Text("Import a statement downloaded from net banking as CSV. Rows already captured from SMS are merged, not doubled. " +
            "For Excel or PDF statements, use the Kosh web app on your computer.", fontSize = 13.sp)
        OutlinedButton(modifier = Modifier.padding(top = 8.dp), onClick = { pickCsv.launch(arrayOf("text/*", "application/csv", "application/vnd.ms-excel", "*/*")) }) { Text("Choose CSV file") }
    }
    result?.let { Text(it, fontSize = 13.sp, color = MaterialTheme.colorScheme.primary) }

    if (pendingCsv == null) mapping?.let { m0 -> mapGrid?.let { g ->
        ColumnMapDialog(g, m0, onDismiss = { mapping = null; mapGrid = null }) { m -> mapping = m; pendingCsv = StatementParser.applyMapping(g, m).ifEmpty { null }; if (pendingCsv == null) result = "No rows could be read with those columns." }
    } }
    pendingCsv?.let { rows ->
        AlertDialog(onDismissRequest = { pendingCsv = null },
            title = { Text("${rows.size} rows found") },
            text = {
                Column {
                    rows.take(3).forEach { r -> Text("${formatDay(r.dateMillis)} · ${r.narration.take(28)} · ${if (r.debit) "−" else "+"}${Money.format(r.amountPaise)}", fontSize = 12.sp) }
                    TextButton({ pendingCsv = null }) { Text("Wrong columns? Choose them") }
                    Text("Which account is this statement for?", fontSize = 13.sp)
                    accounts.filter { it.kind != "CASH" }.forEach { a ->
                        TextButton({
                            pendingCsv = null
                            scope.launch {
                                result = "Importing…"
                                val c = withContext(Dispatchers.IO) { app.repo.importStatement(rows, a.id) }
                                result = "Imported: saved ${(c[IngestOutcome.POSTED] ?: 0) + (c[IngestOutcome.PENDING] ?: 0)}, " +
                                    "to review ${(c[IngestOutcome.NEEDS_REVIEW] ?: 0) + (c[IngestOutcome.SUSPECTED_DUPLICATE] ?: 0)}, " +
                                    "merged with SMS ${c[IngestOutcome.MERGED] ?: 0}, skipped ${(c[IngestOutcome.IGNORED] ?: 0) + (c[IngestOutcome.ALREADY_SEEN] ?: 0)}."
                            }
                        }) { Text(a.name) }
                    }
                }
            },
            confirmButton = {}, dismissButton = { TextButton({ pendingCsv = null }) { Text("Cancel") } })
    }
}
