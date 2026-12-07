package com.prash.kosh.data

import androidx.room.withTransaction
import com.prash.kosh.engine.TxnStatus
import kotlinx.serialization.json.Json
import java.time.LocalDate

/*
 * Money lent to / borrowed from people, and debit cards — the phone side of web/src/loans.ts and v2.ts.
 * Same storage as the website, so both apps agree without any schema change:
 *  - a loan is a WALLET account "Lent · Ravi" / "Borrowed · Ravi" with bank = "Lent" | "Borrowed";
 *  - every movement is a TRANSFER (category transfers.people) between one of your accounts and the loan account;
 *  - closing a loan archives its account; a due date is a ONE_TIME recurring rule pointing at the loan account;
 *  - a debit card is a WALLET with bank = "debit:<uid of the linked bank account>" that never holds money.
 */

const val LOAN_CATEGORY = "transfers.people"
const val DEBIT_PREFIX = "debit:"

enum class LoanKind(val label: String) { LENT("Lent"), BORROWED("Borrowed") }
enum class LoanStep { PRINCIPAL, REPAYMENT }

fun AccountEntity.isLoan() = kind == "WALLET" && (bank == "Lent" || bank == "Borrowed")
fun AccountEntity.isDebitCard() = kind == "WALLET" && bank?.startsWith(DEBIT_PREFIX) == true
fun AccountEntity.loanKind() = if (bank == "Borrowed") LoanKind.BORROWED else LoanKind.LENT
fun AccountEntity.loanPerson() = name.removePrefix("Lent · ").removePrefix("Borrowed · ")
/** Accounts that hold your own money (loan accounts and debit cards are not). */
fun AccountEntity.isOwnMoney() = !isLoan() && !isDebitCard()

data class Loan(
    val account: AccountEntity, val kind: LoanKind, val person: String, val principal: Long, val settled: Long,
    val pending: Long, val startMillis: Long, val closed: Boolean, val entries: List<TransactionEntity>, val due: LocalDate?,
) {
    val progress: Int get() = if (principal <= 0) 0 else (settled * 100 / principal).toInt().coerceIn(0, 100)
}

private val lenient = Json { ignoreUnknownKeys = true }
private val AUTO_NOTE = Regex("^(Lent to|Borrowed from|Received back from|Paid back to) ")

suspend fun Repository.loans(): List<Loan> {
    val all = db.transactions().all().filter { it.status != TxnStatus.REJECTED.name }
    val rules = db.recurring().all()
    return db.accounts().all().filter { it.isLoan() }.map { a ->
        val kind = a.loanKind()
        val entries = all.filter { it.accountId == a.id || it.toAccountId == a.id }.sortedBy { it.dateMillis }
        val posted = entries.filter { it.status == TxnStatus.POSTED.name }
        val into = posted.filter { it.toAccountId == a.id }.sumOf { it.amountPaise }
        val out = posted.filter { it.accountId == a.id }.sumOf { it.amountPaise }
        val balance = a.openingBalancePaise + into - out
        val due = rules.firstOrNull { it.accountId == a.id && it.frequency == "ONE_TIME" }?.startDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        Loan(a, kind, a.loanPerson(), if (kind == LoanKind.LENT) into else out, if (kind == LoanKind.LENT) out else into,
            if (kind == LoanKind.LENT) balance else -balance, entries.firstOrNull()?.dateMillis ?: 0, a.archived, entries, due)
    }.sortedByDescending { it.startMillis }
}

/** Debit card -> its bank account; anything else unchanged. */
suspend fun Repository.spendAccount(id: Long?): AccountEntity? {
    val a = id?.let { db.accounts().get(it) } ?: return null
    if (!a.isDebitCard()) return a
    val linkUid = a.bank!!.removePrefix(DEBIT_PREFIX)
    val localId = db.sync().metaByUid("accounts", linkUid)?.localKey?.toLongOrNull() ?: linkUid.toLongOrNull()
    return localId?.let { db.accounts().get(it) }
}

/** Records one movement of money on a loan; [accountId] is your own account the money moved through. */
suspend fun Repository.loanMove(loanId: Long, step: LoanStep, amountPaise: Long, dateMillis: Long, accountId: Long, method: String = "OTHER", note: String? = null): Long {
    val loan = db.accounts().get(loanId) ?: error("Loan not found")
    val mine = spendAccount(accountId) ?: error("Choose the account the money moved through")
    val kind = loan.loanKind(); val person = loan.loanPerson()
    val intoLoan = (kind == LoanKind.LENT) == (step == LoanStep.PRINCIPAL)
    val autoNote = when (kind) {
        LoanKind.LENT -> if (step == LoanStep.PRINCIPAL) "Lent to $person" else "Received back from $person"
        LoanKind.BORROWED -> if (step == LoanStep.PRINCIPAL) "Borrowed from $person" else "Paid back to $person"
    }
    return addManual(TransactionEntity(
        type = "TRANSFER", direction = "DEBIT", status = TxnStatus.POSTED.name, amountPaise = amountPaise, dateMillis = dateMillis,
        accountId = if (intoLoan) mine.id else loanId, toAccountId = if (intoLoan) loanId else mine.id, accountLast4 = if (intoLoan) mine.last4 else null,
        categoryId = LOAN_CATEGORY, method = method, merchantName = person, note = note?.takeIf { it.isNotBlank() } ?: autoNote,
        createdAt = 0, updatedAt = 0,
    ))
}

suspend fun Repository.createLoan(kind: LoanKind, person: String, amountPaise: Long, dateMillis: Long, accountId: Long, note: String?): Long {
    require(person.isNotBlank()) { "Enter the person's name" }
    return db.withTransaction {
        val id = db.accounts().insert(AccountEntity(name = "${kind.label} · ${person.trim()}", kind = "WALLET", bank = kind.label))
        loanMove(id, LoanStep.PRINCIPAL, amountPaise, dateMillis, accountId, note = note)
        id
    }
}

suspend fun Repository.setLoanClosed(loanId: Long, closed: Boolean) {
    db.accounts().get(loanId)?.let { db.accounts().update(it.copy(archived = closed)) }
}

/** Sets or clears the "pay back by" date: a one-time recurring rule, which the daily reminder already covers. */
suspend fun Repository.setLoanDue(loanId: Long, due: LocalDate?, amountPaise: Long) {
    val loan = db.accounts().get(loanId) ?: return
    val existing = db.recurring().all().firstOrNull { it.accountId == loanId && it.frequency == "ONE_TIME" }
    if (due == null) { existing?.let { db.recurring().delete(it.id) }; return }
    val person = loan.loanPerson()
    db.recurring().upsert(RecurringRuleEntity(
        id = existing?.id ?: 0, name = if (loan.loanKind() == LoanKind.BORROWED) "Pay back $person" else "$person to pay back",
        type = "TRANSFER", amountPaise = amountPaise.coerceAtLeast(1), categoryId = LOAN_CATEGORY, accountId = loanId,
        frequency = "ONE_TIME", startDate = due.toString(), nextDueDate = due.toString(), remindDaysBefore = 3, active = true,
    ))
}

/** Turns an existing transaction (e.g. an SMS-captured UPI payment) into a movement on a loan. Audited; undo with [unlinkLoan]. */
suspend fun Repository.linkToLoan(txnId: Long, loanId: Long) = db.withTransaction {
    val t = db.transactions().get(txnId) ?: error("Not found")
    val mine = t.accountId?.let { db.accounts().get(it) }?.takeIf { it.isOwnMoney() } ?: error("This transaction has no account of yours to link from")
    val out = t.direction == "DEBIT"
    val after = t.copy(type = "TRANSFER", direction = "DEBIT", categoryId = LOAN_CATEGORY,
        accountId = if (out) mine.id else loanId, toAccountId = if (out) loanId else mine.id, updatedAt = System.currentTimeMillis())
    db.transactions().update(after)
    audit(txnId, "LINKED_LOAN", t, after)
}

suspend fun Repository.unlinkLoan(txnId: Long): Boolean = db.withTransaction {
    val a = db.audit().all().filter { it.transactionId == txnId && it.action == "LINKED_LOAN" }.maxByOrNull { it.at } ?: return@withTransaction false
    // A link made on the web stores web ids; it can only be undone there.
    val prev = a.before?.let { runCatching { lenient.decodeFromString<TransactionEntity>(it) }.getOrNull() } ?: return@withTransaction false
    if (prev.accountId != null && db.accounts().get(prev.accountId) == null) return@withTransaction false
    val cur = db.transactions().get(txnId) ?: return@withTransaction false
    val restored = cur.copy(type = prev.type, direction = prev.direction, categoryId = prev.categoryId, accountId = prev.accountId,
        toAccountId = prev.toAccountId, updatedAt = System.currentTimeMillis())
    db.transactions().update(restored)
    audit(txnId, "UNLINKED_LOAN", cur, restored)
    true
}

private fun squash(s: String) = s.lowercase().replace(Regex("[^a-z]"), "")

/** An open loan whose person's name appears in the payee, for the "Repayment to Ravi?" question in Review. */
suspend fun Repository.suggestLoan(t: TransactionEntity): AccountEntity? {
    if (t.type == "TRANSFER" || t.merchantName.isNullOrBlank() || t.accountId == null) return null
    val name = squash(t.merchantName)
    return db.accounts().all().filter { it.isLoan() && !it.archived }.firstOrNull {
        val p = squash(it.loanPerson()); p.length >= 3 && (name.contains(p) || (p.contains(name) && name.length >= 3))
    }
}

fun isAutoLoanNote(note: String?) = note != null && AUTO_NOTE.containsMatchIn(note)

/** The sync uid of an account (same rule as SyncEngine.uidFor), created now if the account has none yet. */
suspend fun Repository.accountUid(id: Long): String {
    db.sync().metaByLocal("accounts", id.toString())?.let { return it.uid }
    val a = db.accounts().get(id) ?: error("Account not found")
    var uid = when {
        a.kind == "CASH" && a.name == "Cash" -> "acct:cash"
        a.last4 != null -> "acct:${(a.bank ?: "").lowercase()}:${a.last4}:${a.kind.lowercase()}"
        else -> java.util.UUID.randomUUID().toString()
    }
    if (db.sync().metaByUid("accounts", uid) != null) uid = java.util.UUID.randomUUID().toString()
    db.sync().upsertMeta(SyncMetaEntity("accounts", uid, id.toString(), "0"))
    return uid
}

/** A debit card that spends from [bankAccountId] (payments made with it reduce that bank balance). */
suspend fun Repository.saveDebitCard(id: Long, name: String, last4: String?, bankAccountId: Long) {
    val a = AccountEntity(id = id, name = name.trim(), kind = "WALLET", bank = DEBIT_PREFIX + accountUid(bankAccountId), last4 = last4?.takeIf { it.isNotBlank() })
    if (id == 0L) db.accounts().insert(a) else db.accounts().update(a)
}
