package com.prash.kosh.data

import com.prash.kosh.engine.Analytics
import com.prash.kosh.engine.Frequency
import java.time.LocalDate

/**
 * Kosh 2.0 helpers for the v5 tables (card details, category classes, shared preferences).
 * Preference keys are shared with the web app (web/src/metrics.ts PREF).
 */
object Prefs {
    const val SMALL_TICKET = "smallTicketPaise"
    const val NIGHT_START = "nightStart"
    const val NIGHT_END = "nightEnd"
    const val ESSENTIAL_MONTHLY = "essentialMonthlyPaise"

    fun long(p: Map<String, String>, key: String): Long? = p[key]?.toLongOrNull()
    fun smallTicket(p: Map<String, String>) = long(p, SMALL_TICKET)?.takeIf { it > 0 } ?: Analytics.DEFAULT_SMALL_TICKET_PAISE
    fun nightStart(p: Map<String, String>) = p[NIGHT_START]?.toIntOrNull()?.takeIf { it in 0..23 } ?: Analytics.DEFAULT_NIGHT_START
    fun nightEnd(p: Map<String, String>) = p[NIGHT_END]?.toIntOrNull()?.takeIf { it in 0..23 } ?: Analytics.DEFAULT_NIGHT_END
}

/** Newest details per card account (several rows can arrive from two devices; the latest edit wins). */
fun latestCards(rows: List<CardProfileEntity>): Map<Long, CardProfileEntity> =
    rows.groupBy { it.accountId }.mapValues { (_, l) -> l.maxBy { it.updatedAt } }

suspend fun Repository.saveCardProfile(p: CardProfileEntity) {
    val existing = db.profiles().card(p.accountId)
    db.profiles().upsertCard(p.copy(id = existing?.id ?: 0, updatedAt = System.currentTimeMillis()))
}
suspend fun Repository.setSpendClass(categoryId: String, spendClass: String?) {
    if (spendClass == null) db.profiles().deleteClass(categoryId) else db.profiles().upsertClass(CategoryProfileEntity(categoryId, spendClass))
}
suspend fun Repository.setPref(key: String, value: String?) {
    if (value == null) db.profiles().upsertPref(UserPrefEntity(key, "")) else db.profiles().upsertPref(UserPrefEntity(key, value))
}

/** Recurring rules and active instalment plans as forecast schedules (same inputs the web app builds). */
fun schedulesFor(rules: List<RecurringRuleEntity>, investments: List<InvestmentEntity>, lastContribution: Map<Long, Long?>, today: LocalDate): List<Analytics.Schedule> {
    val out = ArrayList<Analytics.Schedule>()
    for (r in rules) {
        if (!r.active || r.type == "TRANSFER") continue
        out += Analytics.Schedule(r.name, r.amountPaise, r.type == "INCOME", r.frequency, LocalDate.parse(r.startDate), runCatching { LocalDate.parse(r.nextDueDate) }.getOrNull())
    }
    for (i in investments) {
        val f = runCatching { Frequency.valueOf(i.frequency) }.getOrNull() ?: continue
        if (i.status != "ACTIVE" || i.installmentPaise == null || f == Frequency.ONE_TIME) continue
        val next = nextInvestmentDue(i, lastContribution[i.id], today) ?: continue
        if (i.maturityDate != null && next.isAfter(LocalDate.parse(i.maturityDate))) continue
        out += Analytics.Schedule(i.name, i.installmentPaise, false, i.frequency, LocalDate.parse(i.startDate), next)
    }
    return out
}

/** Entered card dues as forecast events (only when both the amount due and the due date were entered). */
fun cardDueEvents(cards: Map<Long, CardProfileEntity>, names: Map<Long, String>): List<Analytics.ForecastEvent> =
    cards.values.mapNotNull { c ->
        val due = c.dueDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return@mapNotNull null
        val amt = c.totalDuePaise?.takeIf { it > 0 } ?: return@mapNotNull null
        Analytics.ForecastEvent(due, "${names[c.accountId] ?: "Card"} bill due", amt, false)
    }
