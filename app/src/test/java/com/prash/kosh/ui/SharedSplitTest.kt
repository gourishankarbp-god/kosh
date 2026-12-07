package com.prash.kosh.ui

import com.prash.kosh.ui.screens.computeShares
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SharedSplitTest {
    private val a = -1L; private val b = 1L; private val c = 2L

    @Test fun exactMustAddUp() {
        assertEquals(listOf(33367L, 33367L, 33366L), computeShares(100100, "EXACT", listOf(a, b, c), mapOf(a to "333.67", b to "333.67", c to "333.66")).first)
        assertNull(computeShares(100100, "EXACT", listOf(a, b, c), mapOf(a to "300", b to "300", c to "300")).first)
    }

    @Test fun sharesAndPercent() {
        assertEquals(listOf(50050L, 25025L, 25025L), computeShares(100100, "SHARES", listOf(a, b, c), mapOf(a to "2", b to "1", c to "1")).first)
        assertNull(computeShares(100000, "PERCENT", listOf(a, b), mapOf(a to "50", b to "40")).first)
        assertEquals(listOf(60000L, 40000L), computeShares(100000, "PERCENT", listOf(a, b), mapOf(a to "60", b to "40")).first)
    }

    @Test fun equalAndEmpty() {
        assertEquals(listOf(334L, 333L, 333L), computeShares(1000, "EQUAL", listOf(a, b, c), emptyMap()).first)
        assertNull(computeShares(1000, "EQUAL", emptyList(), emptyMap()).first)
    }
}
