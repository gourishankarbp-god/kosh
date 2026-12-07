package com.prash.kosh.engine

import java.time.LocalDate

/** Receipt/bill photo text (ML Kit, on the phone) -> total, date, shop name. Same rules as web importer.ts extractReceipt. */
object ReceiptParser {
    data class Result(val amountPaise: Long?, val date: LocalDate?, val merchant: String?)

    private val TOTAL_STRONG = Regex("""\b(grand\s*total|net\s*(amount|payable)|amount\s*(due|payable)|total\s*amount|bill\s*amount)\b""", RegexOption.IGNORE_CASE)
    private val TOTAL = Regex("""\btotal\b""", RegexOption.IGNORE_CASE)
    private val NOT_TOTAL = Regex("""sub\s*-?\s*total|total\s*(qty|items?)""", RegexOption.IGNORE_CASE)
    private val TRAILING_NUM = Regex("""(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*$""")
    private val ANY_AMOUNT = Regex("""(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)""", RegexOption.IGNORE_CASE)
    private val DATE = Regex("""\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b""")
    private val HEADER = Regex("""(tax\s*invoice|invoice|bill|receipt|gst|phone|tel|date|cash\s*memo)""", RegexOption.IGNORE_CASE)

    private fun num(s: String): Long? = TRAILING_NUM.find(s)?.groupValues?.get(1)?.replace(",", "")?.toDoubleOrNull()?.let { Math.round(it * 100) }

    fun parse(text: String): Result {
        val lines = text.lines().map { it.trim() }.filter { it.isNotEmpty() }
        var amount: Long? = null
        for (re in listOf(TOTAL_STRONG, TOTAL)) {
            val hits = lines.filter { re.containsMatchIn(it) && !NOT_TOTAL.containsMatchIn(it) }.mapNotNull { num(it) }.filter { it > 0 }
            if (hits.isNotEmpty()) { amount = hits.max(); break }
        }
        if (amount == null) amount = ANY_AMOUNT.find(text)?.groupValues?.get(1)?.replace(",", "")?.toDoubleOrNull()?.let { Math.round(it * 100) }
        val date = DATE.find(text)?.let { m ->
            val (d, mo, y) = m.destructured
            val year = if (y.length == 2) "20$y".toInt() else y.toInt()
            runCatching { LocalDate.of(year, mo.toInt(), d.toInt()) }.getOrNull()
        }
        val merchant = lines.firstOrNull { Regex("[A-Za-z]{3,}").containsMatchIn(it) && !HEADER.containsMatchIn(it) }
            ?.replace(Regex("[^A-Za-z0-9 &.'-]"), "")?.trim()?.take(40)?.ifEmpty { null }
        return Result(amount, date, merchant)
    }
}
