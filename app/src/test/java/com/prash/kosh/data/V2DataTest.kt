package com.prash.kosh.data

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.prash.kosh.engine.CaptureSource
import com.prash.kosh.engine.RawInput
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId

/** Kosh 2.0 on Room: loans (same storage as the web), linking, due dates, sub-budgets, runway, calendar, tax export. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class V2DataTest {
    private lateinit var db: AppDatabase
    private lateinit var repo: Repository
    private val ist = ZoneId.of("Asia/Kolkata")
    private var bank = 0L

    @Before fun setUp() = runBlocking {
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), AppDatabase::class.java).allowMainThreadQueries().build()
        repo = Repository(db); repo.seedIfEmpty()
        bank = db.accounts().insert(AccountEntity(name = "HDFC ••4821", kind = "BANK", bank = "HDFC", last4 = "4821", openingBalancePaise = 10_000_000))
    }
    @After fun tearDown() = db.close()
    private fun now() = System.currentTimeMillis()

    @Test fun loansMatchTheWebAndArePhoneSafe() = runBlocking {
        val loan = repo.createLoan(LoanKind.BORROWED, "Ravi", 1_200_000, now(), bank, null)
        val a = db.accounts().get(loan)!!
        assertEquals("Borrowed · Ravi", a.name); assertEquals("WALLET", a.kind); assertEquals("Borrowed", a.bank)
        repo.loanMove(loan, LoanStep.REPAYMENT, 400_000, now(), bank)
        val l = repo.loans().single()
        assertEquals(1_200_000L, l.principal); assertEquals(400_000L, l.settled); assertEquals(800_000L, l.pending)
        assertTrue(db.transactions().all().all { it.type == "TRANSFER" && it.categoryId == LOAN_CATEGORY })
        repo.setLoanDue(loan, LocalDate.of(2027, 1, 15), l.pending)
        assertEquals(LocalDate.of(2027, 1, 15), repo.loans().single().due)
        assertTrue(repo.monthCalendar(YearMonth.of(2027, 1)).any { it.kind == "loan" && it.name == "Pay back Ravi" })
        repo.setLoanClosed(loan, true); assertTrue(repo.loans().single().closed)
    }

    @Test fun linkAnSmsPaymentToALoanAndUndo() = runBlocking {
        val loan = repo.createLoan(LoanKind.BORROWED, "Ravi", 1_200_000, now(), bank, null)
        val t = repo.addManual(TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 400_000, dateMillis = now(), accountId = bank,
            merchantName = "RAVI KUMAR", categoryId = "other", createdAt = 0, updatedAt = 0))
        assertEquals(loan, repo.suggestLoan(db.transactions().get(t)!!)!!.id)
        repo.linkToLoan(t, loan)
        assertEquals(800_000L, repo.loans().single().pending)
        assertEquals("TRANSFER", db.transactions().get(t)!!.type)
        assertTrue(repo.unlinkLoan(t))
        val back = db.transactions().get(t)!!
        assertEquals("EXPENSE", back.type); assertEquals(bank, back.accountId); assertNull(back.toAccountId); assertEquals("other", back.categoryId)
    }

    @Test fun debitCardSpendsFromItsBank() = runBlocking {
        repo.saveDebitCard(0, "HDFC debit", "1111", bank)
        val card = db.accounts().all().single { it.isDebitCard() }
        assertTrue(card.bank!!.startsWith(DEBIT_PREFIX))
        assertEquals(bank, repo.spendAccount(card.id)!!.id)
    }

    @Test fun subcategoryBudgetCountsOnlyItsOwnSpending() = runBlocking {
        val ym = YearMonth.now(ist)
        repo.saveBudget("food", 1_000_000, false, ym); repo.saveBudget("food.delivery", 200_000, false, ym)
        repo.addManual(TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 235_000, dateMillis = now(), accountId = bank, categoryId = "food.delivery", createdAt = 0, updatedAt = 0))
        repo.addManual(TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 50_000, dateMillis = now(), accountId = bank, categoryId = "food.restaurants", createdAt = 0, updatedAt = 0))
        val rows = repo.budgetRows(ym).associateBy { it.categoryId }
        assertEquals(285_000L, rows["food"]!!.spentPaise); assertEquals(235_000L, rows["food.delivery"]!!.spentPaise)
    }

    @Test fun runwayAndTaxExport() = runBlocking {
        db.recurring().upsert(RecurringRuleEntity(name = "Rent", type = "EXPENSE", amountPaise = 2_000_000, categoryId = "housing.rent", frequency = "MONTHLY",
            startDate = LocalDate.now(ist).plusDays(5).toString(), nextDueDate = LocalDate.now(ist).plusDays(5).toString()))
        repo.addManual(TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 900_000, dateMillis = now() - 86_400_000, accountId = bank, categoryId = "food", createdAt = 0, updatedAt = 0))
        val r = repo.runway()
        assertEquals(9_100_000L, r.start); assertEquals(10_000L, r.dailySpend)
        assertEquals(30 to 9_100_000L - 30 * 10_000 - 2_000_000, r.points.first())
        repo.addManual(TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 2_500_000, dateMillis = now(), accountId = bank, categoryId = "insurance.health", merchantName = "Star Health", createdAt = 0, updatedAt = 0))
        val csv = repo.taxCsv(com.prash.kosh.engine.Metrics.fyStartYear(LocalDate.now(ist)), onlyDeductible = true)
        assertTrue(csv.contains("Star Health") && csv.contains("80D")); assertTrue(!csv.contains(",Food"))
    }

    @Test fun sharedGroupBalances() = runBlocking {
        val g = db.v5().upsertGroup(SharedGroupEntity(name = "Goa", members = "You|Ravi|Anil", createdAt = now()))
        db.v5().upsertEntry(SharedEntryEntity(groupId = g, dateMillis = now(), description = "Hotel", paidBy = "You", amountPaise = 900_000,
            shares = com.prash.kosh.engine.Shared.sharesJson(com.prash.kosh.engine.Shared.equalShares(listOf("You", "Ravi", "Anil"), 900_000)), createdAt = now()))
        assertEquals(600_000L, repo.groupBalances(g)["You"])
    }

    @Test fun receiptIsStoredAsAnAttachment() = runBlocking {
        val t = repo.addManual(TransactionEntity(type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 100, dateMillis = now(), createdAt = 0, updatedAt = 0))
        db.v5().insertAttachment(AttachmentEntity(transactionId = t, name = "bill.jpg", mime = "image/jpeg", sizeBytes = 10, fileKey = "att-1", addedAt = now()))
        assertNotNull(db.v5().allAttachments().singleOrNull { it.transactionId == t })
    }
}
