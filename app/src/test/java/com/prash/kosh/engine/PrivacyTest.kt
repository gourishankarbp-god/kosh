package com.prash.kosh.engine

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class PrivacyTest {
    @After fun reset() { Money.hidden = { false } }

    @Test fun maskedWhileHiddenButRawStaysReal() {
        Money.hidden = { true }
        assertEquals(Money.MASKED, Money.format(12345670))
        assertEquals(Money.MASKED, Money.compact(250000000))
        assertEquals("₹1,23,456.70", Money.format(12345670, raw = true))
        Money.hidden = { false }
        assertEquals("₹1,23,456.70", Money.format(12345670))
    }
}
