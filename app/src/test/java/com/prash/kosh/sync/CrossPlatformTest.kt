package com.prash.kosh.sync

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
        // Schema 4: a shared bill (I paid, split with Ravi) and a receipt on the Swiggy payment.
        val now = System.currentTimeMillis()
        val ravi = db.shared().upsertPerson(com.prash.kosh.data.PersonEntity(name = "Ravi", createdAt = now))
        val bill = db.shared().insertBill(com.prash.kosh.data.SharedBillEntity(title = "Goa villa", dateMillis = now, totalPaise = 300_000, createdAt = now))
        db.shared().insertShares(listOf(com.prash.kosh.data.SharedShareEntity(billId = bill, personId = null, sharePaise = 150_000),
            com.prash.kosh.data.SharedShareEntity(billId = bill, personId = ravi, sharePaise = 150_000)))
        val swiggy = db.transactions().all().single { it.amountPaise == 25_000L }
        db.extras().insertAttachment(com.prash.kosh.data.AttachmentEntity(transactionId = swiggy.id, kind = "RECEIPT", name = "bill.jpg", mime = "image/jpeg",
            sizeBytes = 1234, fileKey = "k-phone.jpg", addedAt = now))
        SyncEngine(db, FolderRemoteStore(dir), MemorySyncState("phoneA")).setup(pass)
        db.close()
    }

    @Test fun read() = runBlocking {
        assumeTrue(System.getenv("KOSH_CROSS") == "read")
        val (db, _) = phone()
        // Join with the 24 words the web app derived from the passphrase: both sides must agree on the key and the word list.
        val words = File(dir, "words.txt").readText().trim()
        assertEquals(24, words.split(' ').size)
        SyncEngine(db, FolderRemoteStore(dir), MemorySyncState("phoneB")).setupWithKey(RecoveryPhrase.toKey(words))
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
        // Schema 4 records from the web, with references mapped back to local ids.
        val ravi = db.shared().people().single { it.name == "Ravi" }
        val st = db.shared().settlements().single()
        assertEquals(ravi.id, st.fromPersonId); assertEquals(null, st.toPersonId); assertEquals(150_000L, st.amountPaise)
        val meera = db.shared().people().single { it.name == "Meera" }
        val dinner = db.shared().bills().single { it.title == "Dinner" }
        assertEquals(meera.id, dinner.paidById)
        assertEquals(setOf(null, meera.id), db.shared().shares().filter { it.billId == dinner.id }.map { it.personId }.toSet())
        val atts = db.extras().allAttachments()
        assertEquals(setOf("k-phone.jpg", "k-web.jpg"), atts.map { it.fileKey }.toSet())
        assertTrue(atts.all { it.transactionId == swiggy.id })
        db.close()
    }
}
