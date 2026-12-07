package com.prash.kosh.sync

import java.security.MessageDigest

/**
 * The 256-bit sync key written as 24 words (BIP-39 English list, standard checksum).
 * With these words a device can open the encrypted Drive data even if the passphrase is forgotten —
 * no server involved. The words ARE the key: anyone holding them can read the synced data.
 * Same algorithm in web/src/recovery.ts.
 */
object RecoveryPhrase {
    class InvalidPhrase(msg: String) : Exception(msg)

    val words: List<String> by lazy {
        (RecoveryPhrase::class.java.getResourceAsStream("/bip39-english.txt") ?: error("BIP-39 word list missing"))
            .bufferedReader().readLines().map { it.trim() }.filter { it.isNotEmpty() }.also { check(it.size == 2048) }
    }
    private val index by lazy { words.withIndex().associate { it.value to it.index } }

    fun fromKey(key: ByteArray): List<String> {
        require(key.size == 32) { "Sync key must be 32 bytes" }
        val bits = BooleanArray(264)
        for (i in 0 until 256) bits[i] = (key[i / 8].toInt() shr (7 - i % 8)) and 1 == 1
        val cs = MessageDigest.getInstance("SHA-256").digest(key)[0].toInt()
        for (i in 0 until 8) bits[256 + i] = (cs shr (7 - i)) and 1 == 1
        return (0 until 24).map { w -> words[(0 until 11).fold(0) { acc, b -> (acc shl 1) or (if (bits[w * 11 + b]) 1 else 0) }] }
    }

    /** Accepts words separated by spaces, commas or new lines, any case; also accepts unique 4-letter prefixes. */
    fun toKey(phrase: String): ByteArray {
        val list = phrase.lowercase().split(Regex("[\\s,;.]+")).filter { it.isNotEmpty() }
        if (list.size != 24) throw InvalidPhrase("The recovery phrase has 24 words; found ${list.size}.")
        val bits = BooleanArray(264)
        list.forEachIndexed { w, word ->
            val i = index[word] ?: words.singleOrNull { word.length >= 4 && it.startsWith(word) }?.let { index[it] }
                ?: throw InvalidPhrase("Word ${w + 1} (\"$word\") is not in the recovery word list.")
            for (b in 0 until 11) bits[w * 11 + b] = (i shr (10 - b)) and 1 == 1
        }
        val key = ByteArray(32) { byte -> (0 until 8).fold(0) { acc, b -> (acc shl 1) or (if (bits[byte * 8 + b]) 1 else 0) }.toByte() }
        val cs = MessageDigest.getInstance("SHA-256").digest(key)[0].toInt() and 0xff
        val got = (0 until 8).fold(0) { acc, b -> (acc shl 1) or (if (bits[256 + b]) 1 else 0) }
        if (cs != got) throw InvalidPhrase("The words are not in the right order or one is mistyped (checksum failed).")
        return key
    }
}
