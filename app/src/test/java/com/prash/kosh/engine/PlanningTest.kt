package com.prash.kosh.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.YearMonth

/** Same cases as the "planning" suite in web/test/features.test.ts. */
class PlanningTest {
    private val today = LocalDate.of(2026, 12, 7)
    private fun flow(key: String, amt: Long, income: Boolean, start: String, f: Frequency, next: String = start) =
        Planning.Flow(key, key, amt, income, LocalDate.parse(start), f, LocalDate.parse(next))

    @Test fun calendarPlacesBillsOnTheirDays() {
        val rent = flow("rent", 2_500_000, false, "2026-01-05", Frequency.MONTHLY, "2026-12-05")
        val emi = flow("emi", 1_200_000, false, "2026-01-31", Frequency.MONTHLY, "2027-01-31")
        val lic = flow("lic", 600_000, false, "2026-03-15", Frequency.QUARTERLY, "2026-12-15")
        val feb = Planning.calendar(listOf(rent, emi, lic), YearMonth.of(2027, 2))
        assertEquals(listOf(5, 28), feb.keys.toList())              // EMI on 31st clamps to 28 Feb; LIC not due in Feb
        assertEquals(listOf(5, 15), Planning.calendar(listOf(rent, lic), YearMonth.of(2027, 3)).keys.toList())
    }

    @Test fun runwayAddsIncomeTakesBillsAndDailySpend() {
        val salary = flow("salary", 10_000_000, true, "2026-01-01", Frequency.MONTHLY, "2027-01-01")
        val rent = flow("rent", 3_000_000, false, "2026-01-10", Frequency.MONTHLY, "2026-12-10")
        val f = Planning.forecast(8_000_000, today, listOf(salary, rent), dailySpend(), 365)
        // Day 3 (10 Dec): 80,000 − 3×1,000 − 30,000 = 47,000
        assertEquals(4_700_000L, f.at(3))
        // Day 30 (6 Jan): + salary 1 Jan − 30 days of spend − one rent
        assertEquals(8_000_000L - 30 * 100_000 - 3_000_000 + 10_000_000, f.at(30))
        assertEquals(LocalDate.of(2026, 12, 31), f.lowestOn)
        assertNull(f.runsOutOn)
        val broke = Planning.forecast(500_000, today, listOf(rent), dailySpend(), 90)
        assertEquals(LocalDate.of(2026, 12, 10), broke.runsOutOn)
    }
    private fun dailySpend() = Planning.averageDaily(9_000_000, 90)  // ₹1,000 a day

    @Test fun overdueBillsCountToday() {
        val rent = flow("rent", 1_000_000, false, "2026-01-01", Frequency.MONTHLY, "2026-12-01")
        assertEquals(4_000_000L, Planning.forecast(5_000_000, today, listOf(rent), 0, 10).at(0))
    }

    @Test fun splitsAddUpExactly() {
        assertEquals(listOf(334L, 333L, 333L), Planning.splitEqual(1000, 3))
        assertEquals(listOf(500L, 250L, 250L), Planning.splitWeighted(1000, listOf(50.0, 25.0, 25.0)))
        assertEquals(1001L, Planning.splitWeighted(1001, listOf(1.0, 1.0, 1.0)).sum())
    }

    @Test fun balancesAndSimplestSettlement() {
        val a = 1L; val b = 2L
        // I paid ₹900 dinner split 3 ways; A paid ₹300 cab split between A and B.
        val bills = listOf(
            Planning.Bill(null, 90_000, listOf(Planning.Share(null, 30_000), Planning.Share(a, 30_000), Planning.Share(b, 30_000))),
            Planning.Bill(a, 30_000, listOf(Planning.Share(a, 15_000), Planning.Share(b, 15_000))),
        )
        val net = Planning.balances(bills, emptyList())
        assertEquals(mapOf<Long?, Long>(null to 60_000L, a to -15_000L, b to -45_000L), net)
        assertEquals(0L, net.values.sum())
        assertEquals(listOf(Planning.Transfer(b, null, 45_000), Planning.Transfer(a, null, 15_000)), Planning.simplify(net))
        // B pays me back ₹450: only A's ₹150 remains.
        val after = Planning.balances(bills, listOf(Planning.Settlement(b, null, 45_000)))
        assertEquals(listOf(Planning.Transfer(a, null, 15_000)), Planning.simplify(after))
    }
}
