package com.prash.kosh.ai

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.core.content.edit
import com.prash.kosh.KoshApp
import com.prash.kosh.data.AppDatabase
import com.prash.kosh.data.LOAN_CATEGORY
import com.prash.kosh.data.SummaryEntity
import com.prash.kosh.data.TransactionEntity
import com.prash.kosh.data.investmentReturns
import com.prash.kosh.data.isOwnMoney
import com.prash.kosh.data.monthCalendar
import com.prash.kosh.engine.TxnStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/*
 * Kosh 2.0 AI — everything runs on the phone. No API keys, no cost, nothing is sent to any AI service.
 *  - LocalLlmProvider: an open model (.litertlm) run by Google AI Edge LiteRT-LM on the phone's GPU/CPU.
 *    The model is downloaded once (Wi-Fi) into filesDir/models/; it is never part of the APK.
 *  - The model can only call read-only tools (AiTools), so numbers always come from the database.
 *  - With no model, every agent falls back to deterministic rules.
 * Same tools, prompts and JSON contract as the web app (web/src/ai.ts).
 */

sealed interface LlmState {
    data object NotDownloaded : LlmState
    data class Downloading(val progress: Float) : LlmState
    data object Initializing : LlmState
    data class Ready(val model: String) : LlmState
    data class Unsupported(val reason: String) : LlmState
    data class Error(val msg: String) : LlmState
}

interface LocalLlmProvider {
    val state: StateFlow<LlmState>
    /** One chat turn. [messages] are (role, text) with role "user" or "assistant". */
    suspend fun generate(system: String, messages: List<Pair<String, String>>, json: Boolean = false, maxTokens: Int = 512): String
}

/** Identifiers removed before any text reaches the model (it stays on the phone, but the habit is kept). */
object Masker {
    private val email = Regex("""\b[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}\b""")
    private val upi = Regex("""\b[\w.-]{2,}@[a-zA-Z]+\b""")
    private val phone = Regex("""(?<!\d)(\+?91[\s-]?)?[6-9]\d{9}(?!\d)""")
    private val ifsc = Regex("""\b[A-Z]{4}0[A-Z0-9]{6}\b""")
    private val pan = Regex("""\b[A-Z]{5}\d{4}[A-Z]\b""")
    private val secret = Regex("""(?i)\b(otp|password|pin|cvv)\b[^\n]{0,40}""")
    private val longDigits = Regex("""(?<![\d.,])([Xx*•]*\d[\d\s-]{6,}\d)(?![\d.,])""")
    fun mask(text: String): String = text.replace(email, "[email]").replace(upi, "[upi-id]").replace(phone, "[phone]")
        .replace(ifsc, "[ifsc]").replace(pan, "[pan]").replace(secret, "[secret removed]")
        .replace(longDigits) { "••" + it.value.filter(Char::isDigit).takeLast(2) }.take(1200)
}

/** A downloadable model. */
data class ModelSpec(val id: String, val label: String, val url: String, val sizeMb: Int, val note: String)

/**
 * LiteRT-LM runtime. Lifecycle rules: engine creation, generation and close() all run on ONE dedicated
 * background thread; Engine and Conversation are AutoCloseable and are closed exactly once.
 */
class LiteRtProvider(private val context: Context) : LocalLlmProvider {
    companion object {
        val MODELS = listOf(
            ModelSpec("qwen2.5-1.5b-q8", "Qwen 2.5 1.5B (recommended)",
                "https://huggingface.co/litert-community/Qwen2.5-1.5B-Instruct/resolve/main/Qwen2.5-1.5B-Instruct_multi-prefill-seq_q8_ekv4096.litertlm",
                1600, "Apache-2.0 licence. About 1.6 GB download; uses ~2 GB of memory while running."),
        )
    }
    private val prefs = context.getSharedPreferences("kosh_local_ai", Context.MODE_PRIVATE)
    @OptIn(ExperimentalCoroutinesApi::class)
    private val thread = Executors.newSingleThreadExecutor { r -> Thread(r, "kosh-llm").apply { isDaemon = true } }.asCoroutineDispatcher()
    private val _state = MutableStateFlow<LlmState>(LlmState.NotDownloaded)
    override val state: StateFlow<LlmState> = _state
    private var engine: com.google.ai.edge.litertlm.Engine? = null
    private var engineClosed: AtomicBoolean? = null
    private val cancelDownload = AtomicBoolean(false)

    val modelsDir: File get() = File(context.filesDir, "models").apply { mkdirs() }
    var modelId: String
        get() = prefs.getString("model", MODELS.first().id) ?: MODELS.first().id
        set(v) = prefs.edit { putString("model", v) }
    /** Optional own link to any .litertlm file (e.g. another LiteRT Community model). */
    var customUrl: String?
        get() = prefs.getString("custom_url", null)
        set(v) = prefs.edit { if (v.isNullOrBlank()) remove("custom_url") else putString("custom_url", v.trim()) }
    private fun spec() = MODELS.firstOrNull { it.id == modelId } ?: MODELS.first()
    fun modelFile(): File = File(modelsDir, (if (customUrl != null) "custom" else spec().id) + ".litertlm")
    fun isDownloaded() = modelFile().let { it.exists() && it.length() > 10_000_000 }

    fun onUnmetered(): Boolean {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return false
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }

    /** Downloads the model (resumable) into filesDir/models/. Wi-Fi only unless [allowMobileData]. */
    suspend fun download(allowMobileData: Boolean = false) = withContext(Dispatchers.IO) {
        if (!allowMobileData && !onUnmetered()) { _state.value = LlmState.Error("Connect to Wi-Fi to download the model (about ${spec().sizeMb / 1000.0} GB)."); return@withContext }
        cancelDownload.set(false)
        val target = modelFile(); val part = File(target.path + ".part")
        try {
            var url = URL(customUrl ?: spec().url)
            var conn: HttpURLConnection
            var hops = 0
            while (true) { // follow redirects across hosts (Hugging Face → its CDN)
                conn = url.openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = false
                if (part.exists()) conn.setRequestProperty("Range", "bytes=${part.length()}-")
                conn.connectTimeout = 20_000; conn.readTimeout = 60_000
                val code = conn.responseCode
                if (code in 300..399 && hops++ < 8) { url = URL(url, conn.getHeaderField("Location")); conn.disconnect(); continue }
                if (code !in 200..299) error("Download failed (HTTP $code)")
                break
            }
            val resumed = conn.responseCode == 206
            val total = (conn.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L) + if (resumed) part.length() else 0
            if (!resumed) part.delete()
            var done = part.length()
            conn.inputStream.use { input ->
                java.io.FileOutputStream(part, true).use { out ->
                    val buf = ByteArray(1 shl 16)
                    while (true) {
                        if (cancelDownload.get()) error("Download paused")
                        val n = input.read(buf); if (n < 0) break
                        out.write(buf, 0, n); done += n
                        if (total > 0) _state.value = LlmState.Downloading(done.toFloat() / total)
                    }
                }
            }
            part.renameTo(target)
            _state.value = LlmState.NotDownloaded
            start()
        } catch (e: Exception) { _state.value = LlmState.Error(e.message ?: "Download failed") }
    }
    fun cancel() = cancelDownload.set(true)

    /** Loads the model into memory (on the dedicated thread). */
    suspend fun start() = withContext(thread) {
        if (engine != null) return@withContext
        if (!isDownloaded()) { _state.value = LlmState.NotDownloaded; return@withContext }
        _state.value = LlmState.Initializing
        val tryBackend = { b: com.google.ai.edge.litertlm.Backend ->
            com.google.ai.edge.litertlm.Engine(com.google.ai.edge.litertlm.EngineConfig(modelFile().path, b, null, null, 2048, null, context.cacheDir.path)).also { it.initialize() }
        }
        engine = try { tryBackend(com.google.ai.edge.litertlm.Backend.GPU()) } catch (gpu: Throwable) {
            try { tryBackend(com.google.ai.edge.litertlm.Backend.CPU()) } catch (cpu: Throwable) { null.also { _state.value = LlmState.Error(cpu.message ?: "The model could not start on this phone") } }
        }
        engineClosed = AtomicBoolean(false)
        if (engine != null) _state.value = LlmState.Ready(if (customUrl != null) "custom model" else spec().label)
    }

    /** Frees the memory. Safe to call more than once. */
    suspend fun stop() = withContext(thread) {
        val e = engine; engine = null
        if (e != null && engineClosed?.compareAndSet(false, true) == true) runCatching { e.close() }
        _state.value = LlmState.NotDownloaded
    }

    suspend fun delete() { stop(); withContext(Dispatchers.IO) { modelsDir.listFiles()?.forEach { it.delete() } } }

    override suspend fun generate(system: String, messages: List<Pair<String, String>>, json: Boolean, maxTokens: Int): String = withContext(thread) {
        val e = engine ?: error("The on-device model is not running")
        val history = messages.dropLast(1).map { (role, text) ->
            if (role == "user") com.google.ai.edge.litertlm.Message.user(text) else com.google.ai.edge.litertlm.Message.model(text)
        }
        val config = com.google.ai.edge.litertlm.ConversationConfig(com.google.ai.edge.litertlm.Contents.of(system), history, emptyList(),
            com.google.ai.edge.litertlm.SamplerConfig(1, 0.95, 0.1, 0))
        val conv = e.createConversation(config)
        val closed = AtomicBoolean(false)
        try {
            val reply = conv.sendMessage(messages.last().second, emptyMap(), null, null, null, maxTokens, null, null)
            reply.contents.contents.joinToString("") { c -> (c as? com.google.ai.edge.litertlm.Content.Text)?.text ?: "" }
        } finally { if (closed.compareAndSet(false, true)) runCatching { conv.close() } }
    }
}

/** First JSON object in a model reply (models sometimes add words around it). */
fun firstJson(text: String): JsonObject? {
    val s = text.replace("```json", "").replace("```", ""); val i = s.indexOf('{'); if (i < 0) return null
    var depth = 0; var inStr = false; var esc = false
    for (j in i until s.length) {
        val c = s[j]
        if (inStr) { if (esc) esc = false else if (c == '\\') esc = true else if (c == '"') inStr = false; continue }
        when (c) { '"' -> inStr = true; '{' -> depth++; '}' -> if (--depth == 0) return runCatching { Json.parseToJsonElement(s.substring(i, j + 1)).jsonObject }.getOrNull() }
    }
    return null
}

/** Read-only tools over the phone database (same names and shapes as web/src/ai.ts TOOLS). */
class AiTools(private val db: AppDatabase, private val repo: com.prash.kosh.data.Repository) {
    private val ist = ZoneId.of("Asia/Kolkata")
    private fun rupees(p: Long) = p / 100.0
    private fun date(s: String?, fallback: LocalDate) = runCatching { LocalDate.parse(s) }.getOrNull() ?: fallback
    private fun ms(d: LocalDate) = d.atStartOfDay(ist).toInstant().toEpochMilli()

    suspend fun run(name: String, args: JsonObject): JsonObject = try { when (name) {
        "getSpendingByCategory" -> spending(args["startDate"]?.jsonPrimitive?.contentOrNull, args["endDate"]?.jsonPrimitive?.contentOrNull)
        "getAccountBalances" -> balances()
        "searchTransactions" -> search(args["query"]?.jsonPrimitive?.contentOrNull ?: "", args["limit"]?.jsonPrimitive?.intOrNull ?: 10)
        "getUpcomingBills" -> bills(args["daysAhead"]?.jsonPrimitive?.intOrNull ?: 30)
        "getPortfolioSummary" -> portfolio()
        else -> buildJsonObject { put("error", "Unknown tool $name") }
    } } catch (e: Exception) { buildJsonObject { put("error", e.message ?: "failed") } }

    suspend fun spending(start: String?, end: String?): JsonObject {
        val today = LocalDate.now(ist); val s = date(start, today.withDayOfMonth(1)); val e = date(end, today)
        val cats = db.categories().all().associateBy { it.id }
        val rows = db.transactions().expenseByTop(ms(s), ms(e.plusDays(1)) - 1).sortedByDescending { it.total }
        return buildJsonObject {
            put("startDate", s.toString()); put("endDate", e.toString()); put("currency", "INR"); put("totalSpent", rupees(rows.sumOf { it.total }))
            put("byCategory", buildJsonArray { rows.forEach { r -> add(buildJsonObject { put("category", cats[r.topCategory]?.name ?: r.topCategory); put("amount", rupees(r.total)) }) } })
        }
    }

    suspend fun balances(): JsonObject {
        val t = db.transactions().all().filter { it.status == TxnStatus.POSTED.name }
        fun bal(id: Long, open: Long) = open + t.filter { it.accountId == id && it.direction == "CREDIT" || it.toAccountId == id && it.direction == "DEBIT" }.sumOf { it.amountPaise } -
            t.filter { it.accountId == id && it.direction == "DEBIT" || it.toAccountId == id && it.direction == "CREDIT" }.sumOf { it.amountPaise }
        return buildJsonObject {
            put("currency", "INR")
            put("accounts", buildJsonArray { db.accounts().all().filter { !it.archived && it.isOwnMoney() }.sortedBy { it.name }.forEach { a ->
                val b = bal(a.id, a.openingBalancePaise)
                add(buildJsonObject { put("name", a.name); put("kind", a.kind); put("balance", rupees(if (a.kind == "CARD") -b else b)); if (a.kind == "CARD") put("note", "amount owed") })
            } })
        }
    }

    suspend fun search(query: String, limit: Int): JsonObject {
        val q = query.lowercase().trim(); val n = limit.coerceIn(1, 20)
        val cats = db.categories().all().associateBy { it.id }
        val list = db.transactions().all().filter { it.status == TxnStatus.POSTED.name && (q.isEmpty() || listOf(it.merchantName, it.note, it.categoryId?.let { c -> cats[c]?.name }).any { s -> s?.lowercase()?.contains(q) == true }) }
            .sortedByDescending { it.dateMillis }.take(n)
        return buildJsonObject {
            put("query", q)
            put("results", buildJsonArray { list.forEach { t -> add(buildJsonObject {
                put("date", java.time.Instant.ofEpochMilli(t.dateMillis).atZone(ist).toLocalDate().toString()); put("type", t.type)
                put("payee", t.merchantName ?: ""); put("category", t.categoryId?.let { cats[it]?.name } ?: ""); put("amount", rupees(t.amountPaise))
            }) } })
        }
    }

    suspend fun bills(daysAhead: Int): JsonObject {
        val days = daysAhead.coerceIn(1, 366); val today = LocalDate.now(ist); val until = today.plusDays(days.toLong())
        val items = (0..(days / 28 + 1)).flatMap { repo.monthCalendar(YearMonth.from(today).plusMonths(it.toLong())) }
            .distinct().filter { !it.date.isBefore(today) && !it.date.isAfter(until) && it.kind != "income" }
        return buildJsonObject {
            put("from", today.toString()); put("to", until.toString()); put("total", rupees(items.sumOf { it.amountPaise }))
            put("bills", buildJsonArray { items.forEach { b -> add(buildJsonObject { put("date", b.date.toString()); put("name", b.name); put("kind", b.kind); put("amount", rupees(b.amountPaise)) }) } })
        }
    }

    suspend fun portfolio(): JsonObject {
        val invs = db.investments().all().filter { it.kind in setOf("LIC", "INSURANCE", "BOND", "FD", "RD") }
        val rows = invs.map { i -> i to repo.investmentReturns(i) }
        return buildJsonObject {
            put("note", "Only LIC, insurance, bonds and deposits are tracked (amounts paid, no market value).")
            put("totalPaidIn", rupees(rows.sumOf { it.second?.paid ?: 0 }))
            put("holdings", buildJsonArray { rows.forEach { (i, r) -> add(buildJsonObject {
                put("name", i.name.replace(Regex("\\d{4,}"), "••")); put("kind", i.kind); put("status", i.status)
                put("paidIn", rupees(r?.paid ?: 0)); put("expectedBack", rupees(r?.received ?: 0)); r?.xirr?.let { put("xirrPercent", Math.round(it * 10000) / 100.0) }
            }) } })
        }
    }
}

/**
 * Checks the on-device model's wording of Kosh's own findings before it is shown (spec §8.2: validated and sanitised).
 * Every rupee amount and percentage in the text must already be in the facts it was given, words like "fraud" are not
 * allowed, and formatting is stripped to plain bullets. Returns null when the text fails (the local findings are shown instead).
 */
object Narrative {
    private val amount = Regex("""₹\s?([\d,]+(?:\.\d{1,2})?)""")
    private val pct = Regex("""(\d+(?:\.\d+)?)\s?%""")
    private fun nums(r: Regex, s: String) = r.findAll(s).map { m ->
        val v = m.groupValues[1].replace(",", ""); if ('.' in v) v.trimEnd('0').trimEnd('.') else v
    }.toSet()

    fun validate(out: String, facts: String): String? {
        val text = out.replace(Regex("""(?m)^#+\s*"""), "").replace("**", "").replace(Regex("""(?m)^\s*[*-]\s+"""), "• ").trim()
        if (text.isBlank() || text.length > 2000) return null
        if (Regex("""(?i)\b(fraud|scam|stolen|irresponsible|wasteful)\b""").containsMatchIn(text)) return null
        val known = nums(amount, facts) + nums(pct, facts) + nums(Regex("""(\d[\d,]*)"""), facts)
        if (!nums(amount, text).all { it in known }) return null
        if (!nums(pct, text).all { it in known }) return null
        return text
    }
}

data class AiSuggestion(val rawId: Long, val type: String, val direction: String, val amountPaise: Long, val merchant: String?, val categoryId: String?, val dateMillis: Long, val confidence: Int)
data class QaResult(val answer: String, val tools: List<String>, val local: Boolean)
data class Finding(val kind: String, val title: String, val detail: String, val amountPaise: Long)

/**
 * The three local agents: Q&A with tools, the smart categoriser (low-confidence messages only) and the
 * subscription & anomaly auditor. Nothing they return is saved without the user: AI-read transactions
 * always go to Review with confidence ≤ 79.
 */
class AiAgents(
    private val context: Context,
    private val dbProvider: () -> AppDatabase = { KoshApp.get(context).db },
    private val repoProvider: () -> com.prash.kosh.data.Repository = { KoshApp.get(context).repo },
) {
    private val db get() = dbProvider()
    private val ist = ZoneId.of("Asia/Kolkata")
    /** The on-device runtime (replaced by a fake in tests). */
    var local: LocalLlmProvider = LiteRtProvider(context)
    val runtime: LiteRtProvider? get() = local as? LiteRtProvider
    private fun ready(): LocalLlmProvider? = local.takeIf { it.state.value is LlmState.Ready }
    private val tools get() = AiTools(db, repoProvider())

    companion object {
        const val TOOL_SPEC = """Tools (read-only, they return JSON from the user's own records):
- getSpendingByCategory {"startDate":"yyyy-MM-dd","endDate":"yyyy-MM-dd"}: spending per category in that period
- getAccountBalances {}: current balance of each account (cards show amount owed)
- searchTransactions {"query":"text","limit":10}: recent matching transactions (max 20)
- getUpcomingBills {"daysAhead":30}: bills, EMIs, premiums and loan dates due soon
- getPortfolioSummary {}: LIC/insurance/bonds/FD/RD paid in, expected maturity value, XIRR"""
        private const val SYSTEM_QA = "You are Kosh, a careful personal-finance assistant for one user in India. Amounts are Indian rupees (₹); the financial year runs April–March. Today is {TODAY}.\n" +
            "You never guess numbers. To get facts, reply with ONLY a JSON object {\"tool\": \"<name>\", \"args\": {...}}. When you have what you need, reply with ONLY {\"answer\": \"<short answer in plain English, using ₹ and Indian digit grouping>\"}.\n" + TOOL_SPEC
        private const val SYSTEM_CAT = "You read one Indian bank/payment message or statement line and return ONLY JSON: {\"merchant\": string, \"category\": string, \"confidence\": number}.\n" +
            "\"category\" must be one of the category ids given. \"confidence\" is 0-100. If it is not money actually moving, use category \"none\" and confidence 0."
    }

    // ---------------------------------------------------------------- 1. Insights Q&A
    suspend fun ask(question: String): QaResult {
        val p = ready() ?: return ruleAnswer(question)
        val msgs = mutableListOf("user" to question); val used = mutableListOf<String>()
        repeat(5) {
            val reply = p.generate(SYSTEM_QA.replace("{TODAY}", LocalDate.now(ist).toString()), msgs, json = true, maxTokens = 400)
            val j = firstJson(reply)
            j?.get("answer")?.jsonPrimitive?.contentOrNull?.let { return QaResult(it, used, false) }
            val tool = j?.get("tool")?.jsonPrimitive?.contentOrNull
            if (tool != null) {
                val out = tools.run(tool, (j["args"] as? JsonObject) ?: JsonObject(emptyMap())); used += tool
                msgs += "assistant" to JsonObject(mapOf("tool" to JsonPrimitive(tool), "args" to ((j["args"] as? JsonObject) ?: JsonObject(emptyMap())))).toString()
                msgs += "user" to "Result of $tool: ${out.toString().take(3500)}\nNow answer, or call another tool."
            } else if (reply.isNotBlank() && !reply.trim().startsWith("{")) return QaResult(reply.trim(), used, false)
            else return ruleAnswer(question).let { it.copy(tools = used + it.tools) }
        }
        return ruleAnswer(question).let { it.copy(tools = used + it.tools) }
    }

    /** Deterministic answers for common questions (no model needed). */
    suspend fun ruleAnswer(q: String): QaResult {
        val s = q.lowercase(); val t = tools
        fun r(p: Double) = com.prash.kosh.engine.Money.format(Math.round(p * 100), showPaise = false)
        val today = LocalDate.now(ist); val ym = YearMonth.from(today)
        fun span(m: YearMonth) = m.atDay(1).toString() to m.atEndOfMonth().toString()
        val days = Regex("""(?:next|in|within)\s+(\d{1,3})\s*days?""").find(s)?.groupValues?.get(1)?.toIntOrNull()
        if (Regex("""\b(bill|due|emi|premium)""").containsMatchIn(s)) {
            val b = t.bills(days ?: 30); val list = b["bills"] as JsonArray
            return QaResult(if (list.isEmpty()) "Nothing due between ${b["from"]!!.jsonPrimitive.content} and ${b["to"]!!.jsonPrimitive.content}." else
                "Due by ${b["to"]!!.jsonPrimitive.content} (${r(b["total"]!!.jsonPrimitive.doubleOrNull ?: 0.0)} in all):\n" + list.joinToString("\n") { x -> val o = x.jsonObject; "• ${o["date"]!!.jsonPrimitive.content}: ${o["name"]!!.jsonPrimitive.content} — ${r(o["amount"]!!.jsonPrimitive.doubleOrNull ?: 0.0)}" },
                listOf("getUpcomingBills"), true)
        }
        if (Regex("""\b(balances?|how much (money )?(do i have|is in)|bank|cash in hand)\b""").containsMatchIn(s)) {
            val list = t.balances()["accounts"] as JsonArray
            return QaResult(list.joinToString("\n") { x -> val o = x.jsonObject; "• ${o["name"]!!.jsonPrimitive.content}: ${r(o["balance"]!!.jsonPrimitive.doubleOrNull ?: 0.0)}${if (o["note"] != null) " owed" else ""}" }.ifEmpty { "No accounts yet." }, listOf("getAccountBalances"), true)
        }
        if (Regex("""\b(lic|policy|policies|bond|fd|rd|deposit|portfolio|investment|xirr|return)""").containsMatchIn(s)) {
            val pf = t.portfolio(); val list = pf["holdings"] as JsonArray
            return QaResult(if (list.isEmpty()) "No policies or deposits recorded." else "Paid in so far: ${r(pf["totalPaidIn"]!!.jsonPrimitive.doubleOrNull ?: 0.0)}.\n" +
                list.joinToString("\n") { x -> val o = x.jsonObject; "• ${o["name"]!!.jsonPrimitive.content} (${o["kind"]!!.jsonPrimitive.content}): paid ${r(o["paidIn"]!!.jsonPrimitive.doubleOrNull ?: 0.0)}" + (o["xirrPercent"]?.let { ", XIRR ${it.jsonPrimitive.content}%" } ?: "") },
                listOf("getPortfolioSummary"), true)
        }
        val cats = db.categories().all().filter { it.kind == "EXPENSE" && it.parentId == null }
        val alias = mapOf("dining" to "food", "eating out" to "food", "restaurant" to "food", "swiggy" to "food", "zomato" to "food", "grocery" to "groceries", "petrol" to "fuel", "rent" to "housing", "medicine" to "health", "doctor" to "health", "movie" to "entertainment")
        val hit = cats.firstOrNull { s.contains(it.name.lowercase().split(' ', '&').first()) } ?: cats.firstOrNull { c -> alias.any { (k, v) -> s.contains(k) && c.id == v } }
        fun catAmount(o: JsonObject, name: String) = (o["byCategory"] as JsonArray).map { it.jsonObject }.firstOrNull { it["category"]!!.jsonPrimitive.content == name }?.get("amount")?.jsonPrimitive?.doubleOrNull ?: 0.0
        if (hit != null && Regex("""\b(compare|vs|versus|last month|previous month|change)\b""").containsMatchIn(s)) {
            val (a1, b1) = span(ym); val (a2, b2) = span(ym.minusMonths(1))
            val now = catAmount(t.spending(a1, b1), hit.name); val before = catAmount(t.spending(a2, b2), hit.name); val d = now - before
            return QaResult("${hit.name}: ${r(now)} this month so far vs ${r(before)} last month — ${if (d == 0.0) "the same" else "${r(kotlin.math.abs(d))} ${if (d > 0) "more" else "less"}"}.", listOf("getSpendingByCategory"), true)
        }
        if (hit != null || Regex("""\b(spend|spent|spending|expense)""").containsMatchIn(s)) {
            val (a, b) = if (Regex("""last month|previous month""").containsMatchIn(s)) span(ym.minusMonths(1)) else span(ym)
            val o = t.spending(a, b)
            return QaResult(if (hit != null) "${hit.name}: ${r(catAmount(o, hit.name))} from $a to $b." else
                "Spent ${r(o["totalSpent"]!!.jsonPrimitive.doubleOrNull ?: 0.0)} from $a to $b. Biggest: " + (o["byCategory"] as JsonArray).take(5).joinToString(", ") { x -> "${x.jsonObject["category"]!!.jsonPrimitive.content} ${r(x.jsonObject["amount"]!!.jsonPrimitive.doubleOrNull ?: 0.0)}" } + ".",
                listOf("getSpendingByCategory"), true)
        }
        Regex("""(?:find|search|show|when did i pay|payments? to)\s+(?:for\s+)?["']?([a-z0-9 &.-]{3,30})""").find(s)?.let { m ->
            val res = t.search(m.groupValues[1].trim(), 10)["results"] as JsonArray
            return QaResult(if (res.isEmpty()) "No transactions matching \"${m.groupValues[1].trim()}\"." else res.joinToString("\n") { x -> val o = x.jsonObject; "• ${o["date"]!!.jsonPrimitive.content} ${o["payee"]!!.jsonPrimitive.content}: ${r(o["amount"]!!.jsonPrimitive.doubleOrNull ?: 0.0)}" }, listOf("searchTransactions"), true)
        }
        return QaResult("Without a downloaded model I can answer questions like: \"Compare my food spend this month vs last month\", \"What bills are due in the next 15 days?\", \"What are my balances?\", \"Find Swiggy\", \"My LIC returns\". Download the model in this screen for free-form questions.", emptyList(), true)
    }

    // ---------------------------------------------------------------- 2. Smart categoriser
    /** Strict JSON in, validated out: unknown categories are refused and confidence is capped at 79 (always Review). */
    suspend fun categorise(text: String): Triple<String?, String, Int>? {
        val p = ready() ?: return null
        val ids = db.categories().all().filter { !it.hidden && it.kind != "TRANSFER" }.map { it.id }
        val j = firstJson(p.generate(SYSTEM_CAT, listOf("user" to "Category ids: ${ids.joinToString(", ")}\nMessage: ${Masker.mask(text)}"), json = true, maxTokens = 120)) ?: return null
        return validate(j, ids.toSet())
    }
    fun validate(j: JsonObject, ids: Set<String>): Triple<String?, String, Int>? {
        val cat = j["category"]?.jsonPrimitive?.contentOrNull ?: return null
        if (cat !in ids) return null
        val conf = (j["confidence"]?.jsonPrimitive?.doubleOrNull ?: 0.0).toInt().coerceIn(0, 79)
        if (conf < 20) return null
        return Triple(j["merchant"]?.jsonPrimitive?.contentOrNull?.take(40), cat, conf)
    }

    /** Ignored messages that still look like money movement. */
    suspend fun unknownMessages(limit: Int = 20) = db.rawMessages().all()
        .filter { it.outcome == "IGNORED" && it.ignoreReason !in setOf("OTP", "PROMOTIONAL", "COLLECT_REQUEST", "FAILED") && it.body.isNotBlank() && it.transactionId == null }
        .filter { Regex("""(?i)(rs\.?|inr|₹)\s*[\d,]+""").containsMatchIn(it.body) }
        .sortedByDescending { it.receivedAt }.take(limit)

    /** The categoriser on skipped messages. Amount and direction come from the message text, never from the model. */
    suspend fun readUnknown(): List<AiSuggestion> {
        if (ready() == null) return emptyList()
        val cats = db.categories().all().associateBy { it.id }
        return unknownMessages().mapNotNull { m ->
            val amt = Regex("""(?i)(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)""").find(m.body)?.groupValues?.get(1)?.replace(",", "")?.toDoubleOrNull() ?: return@mapNotNull null
            val (merchant, cat, conf) = categorise(m.body) ?: return@mapNotNull null
            val kind = cats[cat]?.kind ?: "EXPENSE"
            val credit = Regex("""(?i)\b(credited|received|deposited|refund)\b""").containsMatchIn(m.body) && !Regex("""(?i)\bdebited\b""").containsMatchIn(m.body)
            val type = when { kind == "INCOME" -> if (m.body.contains("refund", true)) "REFUND" else "INCOME"; kind == "INVESTMENT" -> "INVESTMENT"; credit -> "INCOME"; else -> "EXPENSE" }
            AiSuggestion(m.id, type, if (type == "INCOME" || type == "REFUND") "CREDIT" else "DEBIT", Math.round(amt * 100), merchant, cat, m.receivedAt, conf)
        }
    }

    /** Saves accepted suggestions to the Review queue (never straight into totals). */
    suspend fun saveSuggestions(list: List<AiSuggestion>): Int {
        val repo = repoProvider(); var n = 0
        for (s in list) {
            val raw = db.rawMessages().get(s.rawId) ?: continue
            if (raw.transactionId != null) continue
            val now = System.currentTimeMillis()
            val id = repo.addForReview(TransactionEntity(type = s.type, direction = s.direction, status = TxnStatus.NEEDS_REVIEW.name, amountPaise = s.amountPaise,
                dateMillis = s.dateMillis, merchantName = s.merchant, categoryId = s.categoryId, confidence = s.confidence.coerceAtMost(79),
                note = "Read by on-device AI — please check", createdAt = now, updatedAt = now), raw.source)
            db.rawMessages().update(raw.copy(outcome = "RECOGNISED", transactionId = id, confidence = s.confidence))
            n++
        }
        return n
    }

    // ---------------------------------------------------------------- 3. Subscription & anomaly auditor (deterministic; same rules as web audit())
    suspend fun audit(now: Long = System.currentTimeMillis()): List<Finding> {
        val day = 86_400_000L
        val list = db.transactions().all().filter { it.status == TxnStatus.POSTED.name && it.type == "EXPENSE" && it.categoryId != LOAN_CATEGORY }
        val out = mutableListOf<Finding>()
        val sorted = list.sortedBy { it.dateMillis }
        for (i in sorted.indices) for (j in i + 1 until sorted.size) {
            val a = sorted[i]; val b = sorted[j]
            if (b.dateMillis - a.dateMillis > 2 * day) break
            if (a.merchantName != null && a.merchantName == b.merchantName && a.amountPaise == b.amountPaise && !(a.reference != null && a.reference == b.reference) && now - b.dateMillis < 120 * day)
                out += Finding("duplicate", "Possible double charge: ${a.merchantName}", "${com.prash.kosh.engine.Money.format(a.amountPaise)} twice within 2 days", a.amountPaise)
        }
        val ist = this.ist
        list.filter { it.merchantName != null && now - it.dateMillis < 200 * day }.groupBy { it.merchantName!! }.forEach { (m, ts) ->
            val months = ts.groupBy { YearMonth.from(java.time.Instant.ofEpochMilli(it.dateMillis).atZone(ist)) }.mapValues { e -> e.value.maxOf { it.amountPaise } }.toSortedMap()
            if (months.size < 3) return@forEach
            val seq = months.values.toList(); val last = seq.last(); val before = seq.dropLast(1).sorted(); val typical = before[before.size / 2]
            if (before.last() - before.first() <= typical * 0.05 && last > typical * 1.05)
                out += Finding("price_hike", "$m costs more", "${com.prash.kosh.engine.Money.format(typical, showPaise = false)} → ${com.prash.kosh.engine.Money.format(last, showPaise = false)} a month", last - typical)
        }
        val ym = YearMonth.from(java.time.Instant.ofEpochMilli(now).atZone(ist))
        suspend fun top(m: YearMonth) = db.transactions().expenseByTop(m.atDay(1).atStartOfDay(ist).toInstant().toEpochMilli(), m.plusMonths(1).atDay(1).atStartOfDay(ist).toInstant().toEpochMilli() - 1).associate { it.topCategory to it.total }
        val cur = top(ym); val past = listOf(top(ym.minusMonths(1)), top(ym.minusMonths(2)), top(ym.minusMonths(3)))
        val cats = db.categories().all().associateBy { it.id }
        cur.forEach { (c, v) ->
            val avg = past.sumOf { it[c] ?: 0L } / 3
            if (avg > 0 && v > avg * 1.5 && v - avg >= 100_000) out += Finding("spike", "${cats[c]?.name ?: c} is up", "${com.prash.kosh.engine.Money.format(v, showPaise = false)} this month vs about ${com.prash.kosh.engine.Money.format(avg, showPaise = false)} before", v - avg)
        }
        return out.sortedByDescending { it.amountPaise }
    }

    suspend fun auditNote(findings: List<Finding>): String? {
        val p = ready() ?: return null; if (findings.isEmpty()) return null
        return p.generate("You are Kosh. Summarise these findings about the user's spending in at most 4 short bullet points with one practical next step each. Use only the facts given.",
            listOf("user" to findings.joinToString("\n") { "${it.title}: ${it.detail}" }), maxTokens = 300).trim()
    }

    // ---------------------------------------------------------------- Kosh Intelligence briefing (cached by findings fingerprint)

    private val cache = context.getSharedPreferences("kosh_ai_cache", Context.MODE_PRIVATE)
    /** Previously written briefing for exactly these findings, with when it was written. */
    fun cachedBriefing(key: String): Pair<String, Long>? = cache.getString(key, null)?.let { v -> v.substringAfter('|') to (v.substringBefore('|').toLongOrNull() ?: 0) }
    /** True when the on-device model is downloaded and running. */
    val modelReady: Boolean get() = ready() != null

    /**
     * The on-device model rewrites Kosh's findings (already calculated locally, figures included) as a short briefing.
     * Nothing leaves the phone. The result is validated ([Narrative.validate]) and cached by the findings fingerprint,
     * so unchanged data never runs the model again. Null when no model is ready.
     */
    suspend fun briefing(key: String, period: String, lines: List<String>): Pair<String, Long>? {
        cachedBriefing(key)?.let { return it }
        val p = ready() ?: return null
        val facts = lines.joinToString("\n") { "- " + Masker.mask(it) }
        val out = p.generate("You are Kosh, a calm personal-finance assistant for one user in India. Amounts are Indian rupees.",
            listOf("user" to "These findings were calculated by Kosh from my own saved transactions for $period:\n$facts\n\n" +
                "Rewrite them as a short briefing of at most 6 bullet points, most important first. Use only the figures given; do not invent numbers. " +
                "No judgemental words, never say fraud; end with at most one practical next step."), maxTokens = 400)
        val text = Narrative.validate(out, facts) ?: throw IllegalStateException("The on-device model's wording did not match Kosh's figures, so it was not shown.")
        val now = System.currentTimeMillis()
        cache.edit { if (cache.all.size > 30) clear(); putString(key, "$now|$text") }
        return text to now
    }

    // ---------------------------------------------------------------- monthly summary
    suspend fun monthlySummary(month: YearMonth = YearMonth.now(ist).minusMonths(1), force: Boolean = false): SummaryEntity {
        if (!force) db.extras().summary(month.toString())?.let { return it }
        val local = localSummary(month)
        val text = ready()?.let { p -> runCatching { p.generate("You are Kosh. Rewrite these facts as the user's money summary for the month in at most 6 short bullet points, then one practical suggestion. Use only these facts.",
            listOf("user" to "$month\n$local"), maxTokens = 350).trim() }.getOrNull()?.takeIf { it.isNotBlank() } }
        val s = SummaryEntity(id = db.extras().summary(month.toString())?.id ?: 0, month = month.toString(), text = text ?: local,
            source = if (text != null) "AI" else "LOCAL", createdAt = System.currentTimeMillis())
        db.extras().upsertSummary(s)
        return db.extras().summary(month.toString()) ?: s
    }

    private suspend fun localSummary(month: YearMonth): String {
        val cats = db.categories().all().associateBy { it.id }
        fun range(ym: YearMonth) = ym.atDay(1).atStartOfDay(ist).toInstant().toEpochMilli() to ym.plusMonths(1).atDay(1).atStartOfDay(ist).toInstant().toEpochMilli() - 1
        val (f, t) = range(month); val (pf, pt) = range(month.minusMonths(1))
        val cur = db.transactions().countedBetween(f, t); val prev = db.transactions().countedBetween(pf, pt)
        fun sum(l: List<TransactionEntity>, type: String) = l.filter { it.type == type }.sumOf { it.amountPaise }
        val inc = sum(cur, "INCOME"); val exp = sum(cur, "EXPENSE"); val pexp = sum(prev, "EXPENSE")
        val top = db.transactions().expenseByTop(f, t).sortedByDescending { it.total }.take(3)
        return buildString {
            appendLine("• Income ₹${inc / 100}, spending ₹${exp / 100}" + if (inc > 0) ", saved ${((inc - exp) * 100 / inc)}% of income." else ".")
            if (pexp > 0) appendLine("• Spending ${if (exp >= pexp) "up" else "down"} ${kotlin.math.abs(exp - pexp) * 100 / pexp}% from ${month.minusMonths(1)}.")
            if (top.isNotEmpty()) appendLine("• Biggest: " + top.joinToString(", ") { "${cats[it.topCategory]?.name ?: it.topCategory} ₹${it.total / 100}" } + ".")
            appendLine("• ${cur.size} transactions recorded.")
        }.trim()
    }
}
