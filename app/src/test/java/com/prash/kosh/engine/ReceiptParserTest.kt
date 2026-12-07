package com.prash.kosh.engine

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.time.LocalDate

/** The same receipts are checked by the web tests (web/test/features.test.ts). */
class ReceiptParserTest {
    @Test fun sharedFixtures() {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "shared-fixtures/receipts.json") }.first { it.exists() }
        Json.parseToJsonElement(file.readText()).jsonArray.forEach { e ->
            val o = e.jsonObject; val name = o["name"]!!.jsonPrimitive.content
            val r = ReceiptParser.parse(o["text"]!!.jsonPrimitive.content)
            assertEquals(name, o["merchant"]!!.jsonPrimitive.content, r.merchant)
            assertEquals(name, LocalDate.parse(o["date"]!!.jsonPrimitive.content), r.date)
            assertEquals(name, o["total"]!!.jsonPrimitive.long, r.totalPaise)
        }
    }

    @Test fun nothingFound() {
        val r = ReceiptParser.parse("")
        assertEquals(null, r.totalPaise); assertEquals(null, r.date); assertEquals(null, r.merchant)
    }
}
