package com.prash.kosh.engine

import java.security.MessageDigest

/**
 * The 32-byte sync key as 24 BIP-39 English words (256 bits of key + 8-bit SHA-256 checksum).
 * Same words as the web app (crypto.ts keyToPhrase / phraseToKey).
 */
object RecoveryPhrase {
    val WORDS: List<String> by lazy {
        RecoveryPhrase::class.java.getResourceAsStream("bip39-english.txt")!!.bufferedReader().readLines().filter { it.isNotBlank() }
    }

    class InvalidPhrase : Exception("Those words are not a valid Kosh recovery phrase. Check the spelling and order of all 24 words.")

    fun fromKey(key: ByteArray): String {
        require(key.size == 32)
        val check = MessageDigest.getInstance("SHA-256").digest(key)[0].toInt() and 0xff
        val bits = StringBuilder()
        key.forEach { bits.append(String.format("%8s", Integer.toBinaryString(it.toInt() and 0xff)).replace(' ', '0')) }
        bits.append(String.format("%8s", Integer.toBinaryString(check)).replace(' ', '0'))
        return (0 until 24).joinToString(" ") { WORDS[Integer.parseInt(bits.substring(it * 11, it * 11 + 11), 2)] }
    }

    fun toKey(phrase: String): ByteArray {
        val words = phrase.trim().lowercase().split(Regex("\\s+"))
        if (words.size != 24) throw InvalidPhrase()
        val index = WORDS.withIndex().associate { it.value to it.index }
        val bits = StringBuilder()
        for (w in words) {
            val i = index[w] ?: throw InvalidPhrase()
            bits.append(String.format("%11s", Integer.toBinaryString(i)).replace(' ', '0'))
        }
        val key = ByteArray(32) { Integer.parseInt(bits.substring(it * 8, it * 8 + 8), 2).toByte() }
        val check = Integer.parseInt(bits.substring(256, 264), 2)
        if ((MessageDigest.getInstance("SHA-256").digest(key)[0].toInt() and 0xff) != check) throw InvalidPhrase()
        return key
    }
}
