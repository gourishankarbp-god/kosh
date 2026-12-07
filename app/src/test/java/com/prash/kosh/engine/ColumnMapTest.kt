package com.prash.kosh.engine

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.contentOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.ZoneId

/** Same fixture as the web tests (web/test/features.test.ts). */
class ColumnMapTest {
    private val fx = Json.parseToJsonElement(generateSequence(File("").absoluteFile) { it.parentFile }
        .map { File(it, "shared-fixtures/columnmap.json") }.first { it.exists() }.readText()).jsonObject
    private val rows = StatementParser.csvRows(fx["csv"]!!.jsonPrimitive.content)
    private val m = fx["map"]!!.jsonObject.let { o ->
        fun i(k: String) = o[k]!!.jsonPrimitive.int
        StatementParser.ColumnMap(i("header"), i("date"), i("desc"), i("debit"), i("credit"), i("amount"), i("drcr"), i("ref"), o["signed"]!!.jsonPrimitive.boolean)
    }

    @Test fun explicitMapReadsAnyLayout() {
        assertNull("not a bank layout, so no guess", StatementParser.guessMap(rows))
        val got = StatementParser.applyMap(rows, m)
        val want = fx["rows"]!!.jsonArray.map { it.jsonObject }
        assertEquals(want.size, got.size)
        want.zip(got).forEach { (w, g) ->
            assertEquals(w["date"]!!.jsonPrimitive.content, Instant.ofEpochMilli(g.dateMillis).atZone(ZoneId.of("Asia/Kolkata")).toLocalDate().toString())
            assertEquals(w["narration"]!!.jsonPrimitive.content, g.narration)
            assertEquals(w["amountPaise"]!!.jsonPrimitive.long, g.amountPaise)
            assertEquals(w["debit"]!!.jsonPrimitive.boolean, g.debit)
            assertEquals(w["reference"]!!.jsonPrimitive.contentOrNull, g.reference)
        }
        val unsigned = StatementParser.applyMap(rows, m.copy(signed = false)).map { it.debit }
        assertEquals(fx["unsignedDebits"]!!.jsonArray.map { it.jsonPrimitive.boolean }, unsigned)
    }

    @Test fun guessStillReadsBankStatements() {
        val csv = "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/11/26,UPI-SWIGGY-527312345678,0000527312345678,486.00,,10000.00\n02/11/26,NEFT CR-ACME,N123456789,,185000.00,195000.00"
        val g = StatementParser.guessMap(StatementParser.csvRows(csv))!!
        assertEquals(0, g.header); assertEquals(3, g.debit); assertEquals(4, g.credit)
        assertEquals(listOf(true, false), StatementParser.parseCsv(csv).map { it.debit })
    }
}
