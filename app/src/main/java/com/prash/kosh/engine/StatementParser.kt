package com.prash.kosh.engine

import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Reads bank and card statements exported as CSV (the format every Indian net-banking site offers).
 * Finds the header row, works out which columns hold date / narration / debit / credit / amount,
 * and turns each row into a message-like line so the normal recognition, duplicate merging and
 * category rules apply. The web app has the same logic for CSV, Excel and PDF statements.
 */
object StatementParser {
    data class Row(val dateMillis: Long, val narration: String, val amountPaise: Long, val debit: Boolean, val reference: String?)

    private val IST = ZoneId.of("Asia/Kolkata")
    private val dateFormats = listOf("dd/MM/yyyy", "dd/MM/yy", "dd-MM-yyyy", "dd-MM-yy", "dd-MMM-yyyy", "dd-MMM-yy", "dd MMM yyyy", "dd MMM yy", "yyyy-MM-dd", "dd.MM.yyyy", "d/M/yyyy", "d MMM yyyy")
        .map { DateTimeFormatter.ofPattern(it, Locale.ENGLISH) }

    fun parseDate(s: String): LocalDate? {
        val t = s.trim().take(11).trim().replace(Regex("""\s+"""), " ")
        for (f in dateFormats) runCatching { return LocalDate.parse(t, f) }
        for (f in dateFormats) runCatching { return LocalDate.parse(s.trim(), f) }
        return null
    }

    fun splitCsv(line: String, sep: Char = ','): List<String> {
        val out = ArrayList<String>(); val cur = StringBuilder(); var q = false; var i = 0
        while (i < line.length) {
            val c = line[i]
            when {
                c == '"' && q && i + 1 < line.length && line[i + 1] == '"' -> { cur.append('"'); i++ }
                c == '"' -> q = !q
                c == sep && !q -> { out += cur.toString().trim(); cur.clear() }
                else -> cur.append(c)
            }
            i++
        }
        out += cur.toString().trim(); return out
    }

    private fun money(s: String): Long? {
        val t = s.replace(Regex("""(?i)inr|rs\.?|₹|,|\s"""), "").removeSuffix("Dr").removeSuffix("Cr").removeSuffix("DR").removeSuffix("CR")
        if (t.isEmpty() || t == "-" ) return null
        return t.toBigDecimalOrNull()?.movePointRight(2)?.toLong()?.let { kotlin.math.abs(it) }?.takeIf { it > 0 }
    }

    /** Parses a whole CSV text. Rows that are not transactions (opening balance, totals) are skipped. */
    fun parseCsv(text: String): List<Row> {
        val lines = text.lines().filter { it.isNotBlank() }
        val sep = if (lines.take(30).sumOf { it.count { c -> c == ';' } } > lines.take(30).sumOf { it.count { c -> c == ',' } }) ';' else ','
        val rows = lines.map { splitCsv(it, sep) }
        return parseTable(rows)
    }

    /** Which column holds what (-1 = none). Same fields as web statement.ts Mapping. */
    data class Mapping(val headerRow: Int, val date: Int, val desc: Int, val debit: Int = -1, val credit: Int = -1, val amount: Int = -1, val drcr: Int = -1, val ref: Int = -1, val balance: Int = -1)

    /** Raw rows of a CSV file, for the column-mapping step. */
    fun grid(text: String): List<List<String>> {
        val lines = text.lines().filter { it.isNotBlank() }
        val head = lines.take(30)
        val sep = when {
            head.sumOf { it.count { c -> c == ';' } } > head.sumOf { it.count { c -> c == ',' } } -> ';'
            head.sumOf { it.count { c -> c == '\t' } } > head.sumOf { it.count { c -> c == ',' } } -> '\t'
            else -> ','
        }
        return lines.map { splitCsv(it, sep) }
    }

    /** Guesses the columns from the header names; null when no header row is recognised. */
    fun guessMapping(rows: List<List<String>>): Mapping? {
        val headerIdx = rows.indexOfFirst { r -> val l = r.map { it.lowercase() }; l.any { "date" in it } && l.any { it.contains("narration") || it.contains("description") || it.contains("particular") || it.contains("details") || it.contains("remarks") } }
        if (headerIdx < 0) return null
        val h = rows[headerIdx].map { it.lowercase().trim() }
        fun col(vararg keys: String, not: List<String> = emptyList()) = h.indexOfFirst { c -> keys.any { it in c } && not.none { it in c } }
        val date = col("txn date", "transaction date", "tran date").takeIf { it >= 0 } ?: col("date", not = listOf("value"))
        return Mapping(headerIdx, date, col("narration", "description", "particular", "details", "remarks"),
            debit = col("withdrawal", "debit", "dr amount", "paid out"), credit = col("deposit", "credit", "cr amount", "paid in"),
            amount = col("amount", not = listOf("balance", "withdrawal", "deposit", "debit", "credit")),
            drcr = h.indexOfFirst { it == "dr/cr" || it == "cr/dr" || it == "type" || it == "dr / cr" }, ref = col("ref", "chq", "cheque"), balance = col("balance"))
    }

    /** Reads the rows below the header with a given mapping. */
    fun applyMapping(rows: List<List<String>>, m: Mapping): List<Row> {
        val out = ArrayList<Row>()
        for (r in rows.drop(m.headerRow + 1)) {
            fun at(i: Int) = if (i in r.indices) r[i] else ""
            val d = parseDate(at(m.date)) ?: continue
            val narration = at(m.desc).replace(Regex("""\s+"""), " ").trim()
            if (narration.isEmpty() || narration.contains("opening balance", true) || narration.contains("closing balance", true)) continue
            val dr = if (m.debit >= 0 && m.debit != m.amount) money(at(m.debit)) else null
            val cr = if (m.credit >= 0 && m.credit != m.amount) money(at(m.credit)) else null
            val (paise, isDebit) = when {
                dr != null -> dr to true
                cr != null -> cr to false
                m.amount >= 0 -> {
                    val raw = at(m.amount); val v = money(raw) ?: continue
                    val flag = at(m.drcr).lowercase()
                    v to when {
                        flag.startsWith("cr") || raw.endsWith("Cr", true) -> false
                        flag.startsWith("dr") || raw.endsWith("Dr", true) || raw.trim().startsWith("-") -> true
                        else -> true
                    }
                }
                else -> continue
            }
            out += Row(d.atTime(12, 0).atZone(IST).toInstant().toEpochMilli(), narration, paise, isDebit, at(m.ref).takeIf { it.length >= 6 })
        }
        return out
    }

    /** Shared by CSV here and (in the web app) Excel/PDF tables. */
    fun parseTable(rows: List<List<String>>): List<Row> = guessMapping(rows)?.let { applyMapping(rows, it) } ?: emptyList()

    private val upiRef = Regex("""(?<!\d)\d{12}(?!\d)""")
    private val vpa = Regex("""^[\w.-]+@[\w.-]+$""")

    /** "UPI-SWIGGY-swiggy@icici-ICIC0000001-527312345678-Payment" -> ("SWIGGY", "527312345678"). */
    fun clean(narration: String): Pair<String, String?> {
        val ref = upiRef.find(narration)?.value
        val parts = narration.split('-', '/', '|').map { it.trim() }.filter { it.isNotEmpty() }
        val head = parts.firstOrNull()?.uppercase()
        val name = if (head != null && (head.startsWith("UPI") || head in setOf("NEFT CR", "NEFT DR", "IMPS", "NEFT", "RTGS", "POS", "ACH D", "ACH C", "NACH", "MMT")) && parts.size > 1) {
            parts.drop(1).firstOrNull { p -> p.any(Char::isLetter) && !vpa.matches(p) && !Regex("""^[A-Z]{4}0[A-Z0-9]{6}$""").matches(p) && p.uppercase() !in setOf("P2A", "P2M", "UPI", "DR", "CR") } ?: narration
        } else narration
        return name.take(60) to ref
    }

    /** Message-like text for the recognition engine. */
    fun toMessage(r: Row, bank: String?, last4: String?): String {
        val d = java.time.Instant.ofEpochMilli(r.dateMillis).atZone(IST).toLocalDate().format(DateTimeFormatter.ofPattern("dd-MM-yy"))
        val acct = last4?.let { " A/c XX$it" } ?: ""
        val amt = "Rs." + java.math.BigDecimal(r.amountPaise).movePointLeft(2).toPlainString()
        val (name, upi) = clean(r.narration)
        val ref = upi ?: r.reference?.trimStart('0')?.takeIf { it.length >= 6 }
        val method = when { r.narration.startsWith("UPI", true) -> " UPI"; r.narration.contains("NEFT", true) -> " NEFT"; r.narration.contains("IMPS", true) -> " IMPS"; r.narration.startsWith("POS", true) -> " card"; else -> "" }
        val kind = if (r.debit) "debited from" else "credited to"
        // Words like SALARY / REFUND / ATM stay in, so the normal rules can classify the row.
        val extra = if (name != r.narration) " (${r.narration.take(80)})" else ""
        return "$amt $kind${bank?.let { " $it" } ?: ""}$acct on $d$method. Info: $name$extra" + (ref?.let { " Ref $it" } ?: "")
    }
}
