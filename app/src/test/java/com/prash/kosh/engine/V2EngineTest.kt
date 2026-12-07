package com.prash.kosh.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneOffset

/** Kosh 2.0 pure logic; the numbers match web/test/web.test.ts so both apps agree. */
class V2EngineTest {
    private fun d(s: String) = LocalDate.parse(s).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli()

    @Test fun xirrAndCagr() {
        assertEquals(0.10, Returns.xirr(listOf(Returns.Flow(d("2025-01-01"), -10_000_000), Returns.Flow(d("2026-01-01"), 11_000_000)))!!, 1e-4)
        val excel = listOf("2008-01-01" to -1000000L, "2008-03-01" to 275000L, "2008-10-30" to 425000L, "2009-02-15" to 325000L, "2009-04-01" to 275000L).map { Returns.Flow(d(it.first), it.second) }
        assertEquals(0.3734, Returns.xirr(excel)!!, 1e-3)
        assertEquals(0.1487, Returns.cagr(10000, 20000, d("2020-01-01"), d("2025-01-01"))!!, 1e-3)
        assertNull(Returns.xirr(listOf(Returns.Flow(1, -5))))
    }

    @Test fun sharedBills() {
        assertEquals(mapOf("You" to 334L, "A" to 333L, "B" to 333L), Shared.equalShares(listOf("You", "A", "B"), 1000))
        val net = Shared.balances(listOf(
            Shared.Entry("You", 3000, mapOf("You" to 1000L, "A" to 1000L, "B" to 1000L)),
            Shared.Entry("A", 600, mapOf("You" to 200L, "A" to 200L, "B" to 200L)),
            Shared.Entry("B", 300, emptyMap(), isSettlement = true, settleTo = "You"),
        ), listOf("You", "A", "B"))
        assertEquals(0L, net.values.sum()); assertEquals(1500L, net["You"]); assertEquals(-600L, net["A"]); assertEquals(-900L, net["B"])
        assertEquals(listOf(Shared.Payment("B", "You", 900), Shared.Payment("A", "You", 600)), Shared.settlePlan(net))
        assertEquals(mapOf("A" to 5L), Shared.parseShares(Shared.sharesJson(mapOf("A" to 5L))))
    }

    @Test fun taxSections() {
        val parent = mapOf("insurance.health" to "insurance", "education.books" to "education")
        assertEquals("80D", Tax.sectionOf("insurance.health", { parent[it] }, emptyMap()))
        assertEquals("80C", Tax.sectionOf("education.books", { parent[it] }, emptyMap()))
        assertNull(Tax.sectionOf("education.books", { parent[it] }, mapOf("education.books" to "")))
        assertEquals("80C", Tax.sectionOf("insurance.health", { parent[it] }, mapOf("insurance.health" to "80C")))
    }

    @Test fun recoveryPhraseRoundTrip() {
        val key = ByteArray(32) { (it * 7 + 3).toByte() }
        val words = RecoveryPhrase.fromKey(key)
        assertEquals(24, words.split(' ').size)
        assertTrue(key.contentEquals(RecoveryPhrase.toKey(words)))
        assertTrue(key.contentEquals(RecoveryPhrase.toKey("  " + words.uppercase().replace(" ", "   ") + "\n")))
        val broken = words.split(' ').toMutableList().also { it[5] = if (it[5] == "abandon") "ability" else "abandon" }.joinToString(" ")
        assertTrue(runCatching { RecoveryPhrase.toKey(broken) }.isFailure)
        // Same 24 words as the web app (BIP-39): the all-zero key is "abandon" ×23 + "art".
        assertEquals((List(23) { "abandon" } + "art").joinToString(" "), RecoveryPhrase.fromKey(ByteArray(32)))
    }

    @Test fun receiptText() {
        val r = ReceiptParser.parse("MTR RESTAURANT\nLalbagh Road\nTAX INVOICE\nDate: 05/12/2026\nMasala Dosa 1 120.00\nSub Total 240.00\nCGST 6.00\nGrand Total 252.00\nThank you")
        assertEquals(25200L, r.amountPaise); assertEquals(LocalDate.of(2026, 12, 5), r.date); assertEquals("MTR RESTAURANT", r.merchant)
    }

    @Test fun statementColumnMapping() {
        val grid = listOf(listOf("Statement of account"), listOf("Tran Date", "Remarks", "Amount", "Type", "Bal"),
            listOf("03/11/2026", "UPI-SWIGGY-xyz", "250.00", "DR", "9750"), listOf("04/11/2026", "SALARY", "50000", "CR", "59750"))
        val m = StatementParser.guessMapping(grid)!!
        assertEquals(1, m.headerRow); assertEquals(0, m.date); assertEquals(1, m.desc); assertEquals(2, m.amount); assertEquals(3, m.drcr)
        assertEquals(listOf(25000L to true, 5000000L to false), StatementParser.applyMapping(grid, m).map { it.amountPaise to it.debit })
        val odd = listOf(listOf("When", "What", "Out", "In"), listOf("05-11-2026", "Coffee", "120", ""), listOf("06-11-2026", "Refund", "", "80"))
        assertNull(StatementParser.guessMapping(odd))
        assertEquals(listOf(12000L to true, 8000L to false), StatementParser.applyMapping(odd, StatementParser.Mapping(0, 0, 1, debit = 2, credit = 3)).map { it.amountPaise to it.debit })
    }

    @Test fun privacyMask() {
        Money.hidden = { true }; assertEquals(Money.MASKED, Money.format(12345)); Money.hidden = { false }
        assertEquals("₹123.45", Money.format(12345))
    }
}
