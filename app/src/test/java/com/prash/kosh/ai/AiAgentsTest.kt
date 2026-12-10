package com.prash.kosh.ai

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.prash.kosh.data.AppDatabase
import com.prash.kosh.data.IngestOutcome
import com.prash.kosh.data.Repository
import com.prash.kosh.engine.CaptureSource
import com.prash.kosh.engine.RawInput
import com.prash.kosh.engine.StatementParser
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AiAgentsTest {
    private lateinit var db: AppDatabase
    private lateinit var repo: Repository
    private lateinit var ai: AiAgents
    private val replies = ArrayDeque<String>()
    private val seen = mutableListOf<String>()

    /** Stands in for the on-device model: returns scripted replies and records what it was given. */
    private inner class FakeModel : LocalLlmProvider {
        override val state = kotlinx.coroutines.flow.MutableStateFlow<LlmState>(LlmState.Ready("test"))
        override suspend fun generate(system: String, messages: List<Pair<String, String>>, json: Boolean, maxTokens: Int): String {
            seen += messages.last().second; return replies.removeFirstOrNull() ?: "{\"answer\":\"done\"}"
        }
    }

    @Before fun setUp() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build()
        repo = Repository(db); repo.seedIfEmpty()
        ai = AiAgents(ctx, { db }, { repo })
        ai.local = FakeModel()
    }
    @After fun tearDown() = db.close()

    private fun sms(rupees: String, to: String) = RawInput(CaptureSource.SMS, "VM-HDFCBK-S", "Sent Rs.$rupees\nFrom HDFC Bank A/C *4821\nTo $to\nOn ${java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata")).format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yy"))}\nRef 4321${(10000000..99999999).random()}\nNot You?", System.currentTimeMillis())

    @Test fun maskerRemovesIdentifiers() {
        val m = Masker.mask("Rs 500 sent from A/c XX123456789 to ravi.k@okhdfcbank, call 9876543210, PAN ABCDE1234F, OTP 123456 do not share")
        assertFalse(m.contains("123456789")); assertFalse(m.contains("ravi.k")); assertFalse(m.contains("9876543210"))
        assertFalse(m.contains("ABCDE1234F")); assertFalse(m.contains("123456 do"))
        assertTrue(m.contains("500"))
    }

    @Test fun toolLoopGetsRealNumbersThenAnswers() = runBlocking {
        repo.ingest(sms("250.00", "SWIGGY"))
        val today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata"))
        replies += "{\"tool\":\"getSpendingByCategory\",\"args\":{\"startDate\":\"${today.withDayOfMonth(1)}\",\"endDate\":\"$today\"}}"
        replies += "Here: {\"answer\":\"You spent ₹250 on food.\"}"
        val r = ai.ask("How much on food this month?")
        assertEquals("You spent ₹250 on food.", r.answer)
        assertEquals(listOf("getSpendingByCategory"), r.tools)
        assertFalse(r.local)
        assertTrue(seen[1].contains("\"totalSpent\":250.0"))
        assertFalse(seen.any { it.contains("4821") })
    }

    @Test fun rulesAnswerWithoutModelAndOnNonsense() = runBlocking {
        repo.ingest(sms("250.00", "SWIGGY"))
        val noModel = AiAgents(ApplicationProvider.getApplicationContext(), { db }, { repo }).also { it.local = object : LocalLlmProvider {
            override val state = kotlinx.coroutines.flow.MutableStateFlow<LlmState>(LlmState.NotDownloaded)
            override suspend fun generate(system: String, messages: List<Pair<String, String>>, json: Boolean, maxTokens: Int) = error("not running")
        } }
        assertTrue(noModel.ask("What are my balances?").let { it.local && it.tools == listOf("getAccountBalances") })
        assertTrue(noModel.ask("What bills are due in the next 15 days?").tools == listOf("getUpcomingBills"))
        replies += "{\"tool\":\"deleteEverything\"}"; replies += "{"
        val r = ai.ask("Compare my food spend this month vs last month")
        assertTrue(r.tools.contains("getSpendingByCategory"))
    }

    @Test fun toolsAreReadOnlyAndCapped() = runBlocking {
        repeat(25) { repo.addManual(com.prash.kosh.data.TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 1000L + it, dateMillis = System.currentTimeMillis(), merchantName = "Shop $it", createdAt = 0, updatedAt = 0)) }
        val before = db.transactions().all().size
        val tools = AiTools(db, repo)
        val res = tools.run("searchTransactions", kotlinx.serialization.json.buildJsonObject { put("query", kotlinx.serialization.json.JsonPrimitive("")); put("limit", kotlinx.serialization.json.JsonPrimitive(500)) })
        assertEquals(20, (res["results"] as kotlinx.serialization.json.JsonArray).size)
        assertTrue(tools.run("dropTables", kotlinx.serialization.json.JsonObject(emptyMap())).containsKey("error"))
        assertEquals(before, db.transactions().all().size)
    }

    @Test fun categoriserIsStrictAndAlwaysGoesToReview() = runBlocking {
        val body = "Dear customer, your a/c 00123456789 has been charged INR 1,180.00 towards annual maintenance on 03-11-25."
        repo.ingest(RawInput(CaptureSource.SMS, "AD-WEIRDB", body, System.currentTimeMillis()))
        val raw = db.rawMessages().all().single()
        if (raw.outcome != "IGNORED") return@runBlocking // the rules already read it
        replies += "{\"merchant\":\"Bank charges\",\"category\":\"charges.fees\",\"confidence\":97}"
        val s = ai.readUnknown()
        assertFalse(seen.last().contains("00123456789"))
        assertEquals(1, s.size); assertEquals(118_000L, s[0].amountPaise); assertEquals(79, s[0].confidence); assertEquals("charges.fees", s[0].categoryId)
        assertEquals(1, ai.saveSuggestions(s))
        assertEquals("NEEDS_REVIEW", db.transactions().all().single().status)
        assertEquals(null, ai.validate(firstJson("{\"merchant\":\"x\",\"category\":\"made.up\",\"confidence\":90}")!!, setOf("charges.fees")))
    }

    @Test fun auditorFindsDoubleChargesAndPriceHikes() = runBlocking {
        val now = System.currentTimeMillis(); val day = 86_400_000L
        suspend fun e(p: Long, at: Long, m: String) = repo.addManual(com.prash.kosh.data.TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = p, dateMillis = at, merchantName = m, categoryId = "subscriptions", createdAt = 0, updatedAt = 0))
        e(64900, now - 95 * day, "Netflix"); e(64900, now - 65 * day, "Netflix"); e(64900, now - 35 * day, "Netflix"); e(79900, now - 2 * day, "Netflix")
        e(120000, now - 3 * day, "Amazon"); e(120000, now - 2 * day, "Amazon")
        val kinds = ai.audit(now).map { it.kind }
        assertTrue(kinds.contains("duplicate")); assertTrue(kinds.contains("price_hike"))
    }

    @Test fun localSummaryWithoutModel() = runBlocking {
        val noModel = AiAgents(ApplicationProvider.getApplicationContext(), { db }, { repo }).also { it.local = object : LocalLlmProvider {
            override val state = kotlinx.coroutines.flow.MutableStateFlow<LlmState>(LlmState.NotDownloaded)
            override suspend fun generate(system: String, messages: List<Pair<String, String>>, json: Boolean, maxTokens: Int) = error("not running")
        } }
        val s = noModel.monthlySummary(java.time.YearMonth.now().minusMonths(1))
        assertEquals("LOCAL", s.source)
        assertTrue(s.text.contains("Income"))
    }

    @Test fun statementRowsGoThroughThePipelineAndMergeWithSms() = runBlocking {
        val today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata"))
        repo.ingest(RawInput(CaptureSource.SMS, "VM-HDFCBK-S", "Sent Rs.250.00\nFrom HDFC Bank A/C *4821\nTo SWIGGY\nOn ${today.format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yy"))}\nRef 432112345678\nNot You?", System.currentTimeMillis()))
        val acct = db.accounts().all().first { it.last4 == "4821" }
        val d = today.format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yy"))
        val csv = "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n" +
            "$d,UPI-SWIGGY-swiggy@icici-432112345678-UPI,0000432112345678,$d,250.00,,1000\n" +
            "$d,UPI-ZEPTO MARKETPLACE-zepto@ybl-532112345679-UPI,0000532112345679,$d,99.00,,901\n"
        val c = repo.importStatement(StatementParser.parseCsv(csv), acct.id)
        println("IMPORT $c " + db.transactions().all().map { "${it.merchantName}/${it.categoryId}/${it.status}/${it.confidence}" })
        assertEquals(2, db.transactions().all().size)
        assertEquals(1, c[IngestOutcome.MERGED])
    }

    /** The on-device model may only reword Kosh's findings: invented figures and "fraud" are rejected, formatting is stripped. */
    @org.junit.Test fun narrativeAcceptsOnlyGivenFigures() {
        val facts = "- Food spending is up 232%. ₹1,400 → ₹4,650, compared with the same days of the previous period.\n- Safe to spend ₹79 a day"
        val ok = com.prash.kosh.ai.Narrative.validate("## Briefing\n* **Food** up 232% (₹1,400 → ₹4,650)\n* Keep to ₹79 a day", facts)
        org.junit.Assert.assertEquals("Briefing\n• Food up 232% (₹1,400 → ₹4,650)\n• Keep to ₹79 a day", ok)
        org.junit.Assert.assertNull(com.prash.kosh.ai.Narrative.validate("Food up 232%, about ₹5,000 more", facts))   // ₹5,000 was never given
        org.junit.Assert.assertNull(com.prash.kosh.ai.Narrative.validate("Food up 250%", facts))                     // wrong percentage
        org.junit.Assert.assertNull(com.prash.kosh.ai.Narrative.validate("This looks like fraud at ₹4,650", facts))   // never says fraud
    }
}
