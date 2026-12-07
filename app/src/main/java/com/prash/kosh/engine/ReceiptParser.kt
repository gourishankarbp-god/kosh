package com.prash.kosh.engine

import java.time.LocalDate

/**
 * Reads merchant, date and total from the text of a photographed shop receipt (on-device OCR output).
 * Pure Kotlin; the web app has the same rules in web/src/receipt.ts — change both together.
 * The result only pre-fills a form: the owner checks it before anything is saved.
 */
object ReceiptParser {
    data class Result(val merchant: String?, val date: LocalDate?, val totalPaise: Long?)

    private val amount = Regex("""(?<![\d.])(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?(?![\d])""")
    // Highest priority first: a "grand total" beats "net amount" beats a plain "total".
    private val totalLabels = listOf(
        Regex("""(?i)grand\s*total"""),
        Regex("""(?i)(net\s*(amount|payable|total)|amount\s*(payable|due|paid)|total\s*(amount|payable|due)|bill\s*amount|to\s*pay)"""),
        Regex("""(?i)\btotal\b"""),
    )
    private val notTotal = Regex("""(?i)sub\s*-?\s*total|total\s*(qty|quantity|items?|savings?|discount|tax|gst)|items?\s*total|tax\s*total""")
    private val skipMerchant = Regex("""(?i)tax\s*invoice|invoice|receipt|cash\s*memo|bill\s*(no|of)|gstin|gst\s*no|welcome|thank|phone|ph[:.]|tel[:.]|mob|www\.|@|fssai|date|time|cashier|table|order|^\W*$""")

    fun parse(text: String): Result {
        val lines = text.lines().map { it.trim() }.filter { it.isNotEmpty() }
        return Result(merchant(lines), date(text), total(lines))
    }

    private fun amountsIn(line: String): List<Long> = amount.findAll(line).mapNotNull { m ->
        val whole = m.groupValues[1].replace(",", "").toLongOrNull() ?: return@mapNotNull null
        val frac = m.groupValues[2].padEnd(2, '0').ifEmpty { "00" }.toLong()
        whole * 100 + frac
    }.filter { it > 0 }.toList()

    internal fun total(lines: List<String>): Long? {
        for (label in totalLabels) {
            // Receipts often repeat the total; the last labelled line is the final one.
            for (i in lines.indices.reversed()) {
                val l = lines[i]
                if (!label.containsMatchIn(l) || notTotal.containsMatchIn(l)) continue
                val here = amountsIn(l.substring(label.find(l)!!.range.last + 1))
                val v = here.lastOrNull() ?: lines.getOrNull(i + 1)?.let { amountsIn(it).lastOrNull() }
                if (v != null) return v
            }
        }
        // No label: the largest amount written with paise (e.g. 1,234.50).
        return lines.flatMap { l -> amount.findAll(l).filter { it.groupValues[2].length == 2 }.map { amountsIn(it.value).firstOrNull() ?: 0 }.toList() }
            .filter { it > 0 }.maxOrNull()
    }

    private val months = mapOf("jan" to 1, "feb" to 2, "mar" to 3, "apr" to 4, "may" to 5, "jun" to 6, "jul" to 7, "aug" to 8, "sep" to 9, "oct" to 10, "nov" to 11, "dec" to 12)
    private val ymd = Regex("""\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b""")
    private val dmy = Regex("""\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b""")
    private val dMonY = Regex("""\b(\d{1,2})[\s-]*([A-Za-z]{3})[a-z]*[\s,'-]*(\d{2,4})\b""")

    internal fun date(text: String): LocalDate? {
        fun make(y: Int, m: Int, d: Int): LocalDate? {
            val yy = if (y < 100) 2000 + y else y
            if (yy !in 2000..2100) return null
            return runCatching { LocalDate.of(yy, m, d) }.getOrNull()
        }
        ymd.find(text)?.let { m -> make(m.groupValues[1].toInt(), m.groupValues[2].toInt(), m.groupValues[3].toInt())?.let { return it } }
        dmy.findAll(text).forEach { m -> make(m.groupValues[3].toInt(), m.groupValues[2].toInt(), m.groupValues[1].toInt())?.let { return it } }
        dMonY.findAll(text).forEach { m ->
            val mo = months[m.groupValues[2].lowercase()] ?: return@forEach
            make(m.groupValues[3].toInt(), mo, m.groupValues[1].toInt())?.let { return it }
        }
        return null
    }

    internal fun merchant(lines: List<String>): String? = lines.take(6).firstOrNull { l ->
        l.count(Char::isLetter) >= 3 && l.count(Char::isDigit) <= l.length / 3 && !skipMerchant.containsMatchIn(l)
    }?.replace(Regex("""\s+"""), " ")?.trim(' ', '*', '-', '=', '.', ',')?.let { titleCase(it) }?.take(60)

    private fun titleCase(s: String) = if (s == s.uppercase()) s.lowercase().split(' ').joinToString(" ") { w -> w.replaceFirstChar { it.uppercase() } } else s
}
