package com.prash.kosh.data

import org.junit.Assert.assertEquals
import org.junit.Test

/** Same cases as the web test "duplicate merge" (web/test/features.test.ts). */
class DuplicateMergeTest {
    private val base = TransactionEntity(id = 1, type = "EXPENSE", direction = "DEBIT", status = "POSTED", amountPaise = 48600, dateMillis = 1,
        accountId = 1, accountLast4 = "4821", categoryId = "other", method = "UPI", sources = "SMS", createdAt = 1, updatedAt = 1)

    @Test fun fillsGapsOnly() {
        val dup = base.copy(id = 2, sources = "NOTIFICATION,SMS", merchantName = "Swiggy", categoryId = "food.delivery", reference = "527312345678",
            note = "dinner", accountId = 2, amountPaise = 99)
        val m = mergeDuplicate(base, dup)
        assertEquals(base.copy(sources = "SMS,NOTIFICATION", merchantName = "Swiggy", categoryId = "food.delivery", reference = "527312345678", note = "dinner"), m)
        assertEquals("groceries", mergeDuplicate(base.copy(categoryId = "groceries"), dup).categoryId)
    }
}
