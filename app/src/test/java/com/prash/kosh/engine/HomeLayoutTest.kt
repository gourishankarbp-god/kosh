package com.prash.kosh.engine

import com.prash.kosh.engine.HomeLayout.Item
import org.junit.Assert.assertEquals
import org.junit.Test

/** Same cases as web/test/homeLayout.test.ts. */
class HomeLayoutTest {
    private val known = listOf("a", "b", "c", "d")

    @Test fun emptyGivesDefaultOrderAllVisible() {
        assertEquals(known.map { Item(it, true) }, HomeLayout.parse(null, known))
        assertEquals(known.map { Item(it, true) }, HomeLayout.parse("", known))
    }
    @Test fun savedOrderHiddenUnknownAndNewWidgets() {
        // "x" is no longer a widget, "b" repeats, "d" is new since the order was saved.
        assertEquals(listOf(Item("c", true), Item("a", false), Item("b", true), Item("d", true)), HomeLayout.parse("c, -a,b,x,-b", known))
    }
    @Test fun roundTripMoveAndToggle() {
        val l = HomeLayout.parse("c,-a,b", known)
        assertEquals("c,-a,b,d", HomeLayout.serialize(l))
        assertEquals("-a,c,b,d", HomeLayout.serialize(HomeLayout.move(l, 1, -1)))
        assertEquals("c,-a,b,d", HomeLayout.serialize(HomeLayout.move(l, 0, -1))) // already first
        assertEquals("-a,b,d,c", HomeLayout.serialize(HomeLayout.move(l, 0, 10)))
        assertEquals("c,a,b,d", HomeLayout.serialize(HomeLayout.toggle(l, "a")))
        assertEquals(l, HomeLayout.parse(HomeLayout.serialize(l), known))
    }
}
