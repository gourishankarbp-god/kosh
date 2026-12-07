package com.prash.kosh.sync

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class RecoveryPhraseTest {
    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    /** Official BIP-39 English test vectors (trezor/python-mnemonic vectors.json, 256-bit entropy). */
    @Test fun officialVectors() {
        assertEquals((List(23) { "abandon" } + "art").joinToString(" "), RecoveryPhrase.fromKey(ByteArray(32)).joinToString(" "))
        assertEquals("legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title",
            RecoveryPhrase.fromKey(ByteArray(32) { 0x7f }).joinToString(" "))
        assertEquals((List(23) { "zoo" } + "vote").joinToString(" "), RecoveryPhrase.fromKey(ByteArray(32) { -1 }).joinToString(" "))
        assertEquals("letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless",
            RecoveryPhrase.fromKey(ByteArray(32) { 0x80.toByte() }).joinToString(" "))
        assertArrayEquals(hex("8080808080808080808080808080808080808080808080808080808080808080"),
            RecoveryPhrase.toKey("letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless"))
    }

    @Test fun roundTripsRealKeysAndForgivesFormatting() {
        repeat(50) {
            val key = SyncCrypto.deriveKey("passphrase $it", SyncCrypto.newSalt())
            val words = RecoveryPhrase.fromKey(key)
            assertEquals(24, words.size)
            assertArrayEquals(key, RecoveryPhrase.toKey(words.joinToString(" ")))
            assertArrayEquals(key, RecoveryPhrase.toKey(words.joinToString(",\n").uppercase()))
            assertArrayEquals(key, RecoveryPhrase.toKey(words.joinToString(" ") { it.take(4) }))
        }
    }

    @Test fun rejectsTyposWrongOrderAndWrongLength() {
        val words = RecoveryPhrase.fromKey(SyncCrypto.deriveKey("x", SyncCrypto.newSalt()))
        assertThrows(RecoveryPhrase.InvalidPhrase::class.java) { RecoveryPhrase.toKey(words.drop(1).joinToString(" ")) }
        assertThrows(RecoveryPhrase.InvalidPhrase::class.java) { RecoveryPhrase.toKey((listOf("notaword") + words.drop(1)).joinToString(" ")) }
        val swapped = words.toMutableList().also { val t = it[0]; it[0] = it[5]; it[5] = t }
        if (swapped != words) assertThrows(RecoveryPhrase.InvalidPhrase::class.java) { RecoveryPhrase.toKey(swapped.joinToString(" ")) }
    }
}
