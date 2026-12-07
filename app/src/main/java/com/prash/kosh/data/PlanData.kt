package com.prash.kosh.data

import androidx.room.withTransaction
import com.prash.kosh.engine.Frequency
import com.prash.kosh.engine.Planning
import java.time.LocalDate
import java.time.ZoneId

// Reads the local records into the inputs of engine/Planning (calendar, runway, shared expenses).
// The web app does the same in web/src/plandata.ts.

private val IST: ZoneId = ZoneId.of("Asia/Kolkata")
private const val DAY = 86_400_000L

/** A calendar flow with what it is: "RECURRING" (a bill or income rule) or the investment kind (LIC, BOND, ...). */
data class PlanFlow(val flow: Planning.Flow, val kind: String, val refId: Long, val remindDaysBefore: Int)

/** Active recurring payments/incomes and active policy premiums or instalments. */
suspend fun Repository.planFlows(today: LocalDate): List<PlanFlow> {
    val out = ArrayList<PlanFlow>()
    db.recurring().active().forEach { r ->
        val freq = runCatching { Frequency.valueOf(r.frequency) }.getOrDefault(Frequency.MONTHLY)
        val start = runCatching { LocalDate.parse(r.startDate) }.getOrNull() ?: return@forEach
        val due = runCatching { LocalDate.parse(r.nextDueDate) }.getOrNull() ?: return@forEach
        out += PlanFlow(Planning.Flow("r${r.id}", r.name, r.amountPaise, r.type == "INCOME", start, freq, due), "RECURRING", r.id, r.remindDaysBefore)
    }
    val entries = db.investments().allEntries().groupBy { it.investmentId }
    db.investments().active().forEach { i ->
        val amount = i.installmentPaise ?: return@forEach
        if (amount <= 0) return@forEach
        val last = entries[i.id]?.filter { it.kind == "CONTRIBUTION" }?.maxOfOrNull { it.dateMillis }
        val due = nextInvestmentDue(i, last, today) ?: return@forEach
        val freq = runCatching { Frequency.valueOf(i.frequency) }.getOrDefault(Frequency.ONE_TIME)
        out += PlanFlow(Planning.Flow("i${i.id}", i.name, amount, false, LocalDate.parse(i.startDate), freq, due), i.kind, i.id, 3)
    }
    return out
}

/** Everyday spending per day: saved expenses of the last 90 days (at least 14 days' worth) not tied to a recurring payment. */
suspend fun Repository.dailySpend(now: Long = System.currentTimeMillis()): Long {
    val from = now - 90 * DAY
    val first = db.transactions().firstEverydaySpend(from, now) ?: return 0
    val days = ((now - first + DAY - 1) / DAY).toInt().coerceIn(14, 90)
    return Planning.averageDaily(db.transactions().everydaySpend(from, now), days)
}

/** Projected spendable money (bank + wallet + cash − card dues) for [days] days. */
suspend fun Repository.runway(today: LocalDate = LocalDate.now(IST), days: Int = 365): Planning.Forecast {
    val flows = db.transactions().accountFlows().associateBy { it.accountId }
    val bal = { a: AccountEntity -> a.openingBalancePaise + (flows[a.id]?.inflow ?: 0) - (flows[a.id]?.outflow ?: 0) }
    val accounts = db.accounts().all().filter { !it.archived }
    val start = accounts.filter { it.kind == "BANK" || it.kind == "WALLET" || it.kind == "CASH" }.sumOf(bal) +
        accounts.filter { it.kind == "CARD" }.sumOf(bal) // card balances are negative when money is owed
    return Planning.forecast(start, today, planFlows(today).map { it.flow }, dailySpend(), days)
}

// ------------------------------------------------------------ shared expenses

data class SharedBillView(val bill: SharedBillEntity, val shares: List<SharedShareEntity>)

fun sharedBalances(bills: List<SharedBillView>, settlements: List<SettlementEntity>): Pair<Map<Long?, Long>, List<Planning.Transfer>> {
    val net = Planning.balances(
        bills.map { b -> Planning.Bill(b.bill.paidById, b.bill.totalPaise, b.shares.map { Planning.Share(it.personId, it.sharePaise) }) },
        settlements.map { Planning.Settlement(it.fromPersonId, it.toPersonId, it.amountPaise) })
    return net to Planning.simplify(net)
}

/** Saves a bill and its shares (replacing the old shares when editing). Returns the bill id. */
suspend fun Repository.saveSharedBill(bill: SharedBillEntity, shares: List<SharedShareEntity>): Long = db.withTransaction {
    val dao = db.shared()
    val id = if (bill.id == 0L) dao.insertBill(bill) else { dao.updateBill(bill); bill.id }
    dao.deleteShares(id)
    dao.insertShares(shares.filter { it.sharePaise > 0 }.map { it.copy(id = 0, billId = id) })
    id
}

suspend fun Repository.deleteSharedBill(id: Long) = db.withTransaction { db.shared().deleteShares(id); db.shared().deleteBill(id) }

/** My share recorded as an ordinary expense (so budgets and reports see it). */
suspend fun Repository.recordMyShare(title: String, myShare: Long, dateMillis: Long, accountId: Long?, categoryId: String?): Long =
    addManual(TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = myShare, dateMillis = dateMillis,
        accountId = accountId, merchantName = title, categoryId = categoryId, note = "My share of a shared bill",
        createdAt = 0, updatedAt = 0))
