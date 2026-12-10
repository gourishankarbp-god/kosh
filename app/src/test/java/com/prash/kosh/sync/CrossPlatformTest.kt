package com.prash.kosh.sync

import com.prash.kosh.data.loans
import com.prash.kosh.data.toEngine

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.prash.kosh.data.AppDatabase
import com.prash.kosh.data.Migrations
import com.prash.kosh.data.Repository
import com.prash.kosh.engine.CaptureSource
import com.prash.kosh.engine.RawInput
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/**
 * Phone <-> web compatibility, driven by scripts/cross-test.sh:
 *  1. KOSH_CROSS=write: the phone creates the encrypted space in a folder standing in for Drive.
 *  2. the web test (web/test/cross.test.ts) joins, checks, edits and adds records.
 *  3. KOSH_CROSS=read: a fresh phone joins and must see the web's changes.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class CrossPlatformTest {
    private val dir = File(System.getProperty("user.dir"), "../build/cross-drive").canonicalFile
    private val pass = "cross platform passphrase"

    private fun phone(): Pair<AppDatabase, Repository> = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().addCallback(Migrations.TRIGGERS_CALLBACK).build()
        db to Repository(db).also { it.seedIfEmpty() }
    }

    @Test fun write() = runBlocking {
        assumeTrue(System.getenv("KOSH_CROSS") == "write")
        dir.deleteRecursively(); dir.mkdirs()
        val (db, repo) = phone()
        val d = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata")).format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yy"))
        repo.ingest(RawInput(CaptureSource.SMS, "VM-HDFCBK-S", "Sent Rs.250.00\nFrom HDFC Bank A/C *4821\nTo SWIGGY\nOn $d\nRef 432112345678\nNot You?", System.currentTimeMillis()))
        SyncEngine(db, FolderRemoteStore(dir), MemorySyncState("phoneA")).setup(pass)
        assertTrue(String(File(dir, "kosh-meta.json").readBytes()).contains("\"schema\":6"))
        db.close()
    }

    @Test fun read() = runBlocking {
        assumeTrue(System.getenv("KOSH_CROSS") == "read")
        val (db, _) = phone()
        SyncEngine(db, FolderRemoteStore(dir), MemorySyncState("phoneB")).setup(pass)
        val all = db.transactions().all()
        val swiggy = all.single { it.amountPaise == 25_000L }
        assertEquals("edited on the web", swiggy.note)
        val web = all.single { it.amountPaise == 1_234_500L }
        assertEquals("Web shop", web.merchantName)
        assertEquals("POSTED", web.status)
        assertEquals("4821", db.accounts().all().first { it.id == web.accountId }.last4)
        val split = db.extras().splitsFor(listOf(web.id))
        assertEquals(2, split.size)
        assertTrue(db.budgets().all().any { it.categoryId == "food" && it.monthlyLimitPaise == 500_000L })
        // Kosh 2.0 tables written by the web.
        val g = db.v5().groups().single { it.name == "Goa trip" }
        assertEquals(300_000L, com.prash.kosh.engine.Shared.balances(db.v5().entries(g.id).map { it.toEngine() }, com.prash.kosh.engine.Shared.members(g.members))["You"])
        assertEquals(web.id, db.v5().entries(g.id).single().transactionId)
        assertEquals("80G", db.v5().taxSections().single { it.categoryId == "shopping.clothing" }.section)
        assertEquals(web.id, db.v5().allAttachments().single().transactionId) // the unknown "kind" column was skipped, not fatal
        // 2.1 tables: card details point at the phone's own account id; preferences and classes keep their text keys.
        val card = db.profiles().allCards().single()
        assertEquals(web.accountId, card.accountId)
        assertEquals(20_000_000L, card.creditLimitPaise); assertEquals(225_000L, card.minDuePaise); assertEquals("2026-12-25", card.dueDate)
        assertEquals("30000", db.profiles().allPrefs().single { it.key == "smallTicketPaise" }.value)
        assertEquals("DISCRETIONARY", db.profiles().allClasses().single { it.categoryId == "shopping" }.spendClass)
        val repo = Repository(db)
        val loan = repo.loans().single { it.person == "Ravi" }
        assertEquals(600_000L, loan.pending) // borrowed 10,000, a linked 4,000 payment paid back
        db.close()
    }

    @Test fun readWithRecoveryPhrase() = runBlocking {
        assumeTrue(System.getenv("KOSH_CROSS") == "read")
        val phrase = File(dir.parentFile, "cross-phrase.txt").readText()
        val (db, _) = phone()
        SyncEngine(db, FolderRemoteStore(dir), MemorySyncState("phoneC")).setupWithKey(com.prash.kosh.engine.RecoveryPhrase.toKey(phrase))
        assertTrue(db.transactions().all().any { it.merchantName == "Web shop" })
        db.close()
    }
}
