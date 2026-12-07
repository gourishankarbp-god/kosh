package com.prash.kosh.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID

/** Files attached to policies and transactions: kept in app-private storage (not visible to other apps) and synced to Drive. */
object Documents {
    fun dir(context: Context) = File(context.filesDir, "documents").apply { mkdirs() }
    fun file(context: Context, d: DocumentEntity) = File(dir(context), d.fileKey)

    suspend fun attach(context: Context, repo: Repository, investmentId: Long, uri: Uri) {
        val cr = context.contentResolver
        var name = "document"; var size = 0L
        cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) { name = c.getString(0) ?: name; size = c.getLong(1) }
        }
        if (size > 10L * 1024 * 1024) { Toast.makeText(context, "Files up to 10 MB", Toast.LENGTH_SHORT).show(); return }
        val key = UUID.randomUUID().toString() + "." + name.substringAfterLast('.', "bin").take(5)
        val out = File(dir(context), key)
        cr.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } } ?: return
        repo.db.extras().insertDocument(DocumentEntity(investmentId = investmentId, name = name, mime = cr.getType(uri) ?: "application/octet-stream",
            sizeBytes = out.length(), fileKey = key, addedAt = System.currentTimeMillis()))
    }

    suspend fun delete(context: Context, repo: Repository, d: DocumentEntity) {
        repo.db.extras().deleteDocument(d.id)
        file(context, d).delete()
    }

    fun open(context: Context, d: DocumentEntity) {
        val f = file(context, d)
        if (!f.exists()) { Toast.makeText(context, "Still downloading from Drive. Try again shortly.", Toast.LENGTH_SHORT).show(); return }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".files", f)
        context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, d.mime)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    // ------------------------------------------------------------ transaction attachments (receipts)

    /** A fresh file in the cache for the camera to write a receipt photo into. */
    fun cameraUri(context: Context): Uri {
        val f = File(File(context.cacheDir, "camera").apply { mkdirs() }, "receipt-${System.currentTimeMillis()}.jpg")
        return FileProvider.getUriForFile(context, context.packageName + ".files", f)
    }

    /** Copies [uri] into app storage (photos shrunk to at most 1600 px JPEG) and links it to transaction [txnId]. */
    suspend fun attachToTransaction(context: Context, repo: Repository, txnId: Long, uri: Uri): Boolean = withContext(Dispatchers.IO) {
        val cr = context.contentResolver
        var name = "receipt"; var size = 0L
        cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) { name = c.getString(0) ?: name; size = c.getLong(1) }
        }
        val mime = cr.getType(uri) ?: "application/octet-stream"
        val image = mime.startsWith("image/") && mime != "image/gif"
        val bytes: ByteArray = (if (image) shrink(context, uri) else null) ?: run {
            if (size > 10L * 1024 * 1024) return@withContext false
            cr.openInputStream(uri)?.use { it.readBytes() } ?: return@withContext false
        }
        if (bytes.size > 10 * 1024 * 1024) return@withContext false
        val ext = if (image) "jpg" else name.substringAfterLast('.', "bin").take(5)
        val key = UUID.randomUUID().toString() + "." + ext
        File(dir(context), key).writeBytes(bytes)
        repo.db.extras().insertAttachment(AttachmentEntity(transactionId = txnId, kind = if (image) "RECEIPT" else "FILE",
            name = name.substringBeforeLast('.') + "." + ext, mime = if (image) "image/jpeg" else mime, sizeBytes = bytes.size.toLong(),
            fileKey = key, addedAt = System.currentTimeMillis()))
        true
    }

    private fun shrink(context: Context, uri: Uri, max: Int = 1600): ByteArray? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= max) sample *= 2
        val bmp = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
        val k = minOf(1f, max.toFloat() / maxOf(bmp.width, bmp.height))
        val scaled = if (k < 1f) Bitmap.createScaledBitmap(bmp, (bmp.width * k).toInt(), (bmp.height * k).toInt(), true) else bmp
        ByteArrayOutputStream().also { scaled.compress(Bitmap.CompressFormat.JPEG, 82, it) }.toByteArray()
    }.getOrNull()

    fun file(context: Context, a: AttachmentEntity) = File(dir(context), a.fileKey)

    suspend fun delete(context: Context, repo: Repository, a: AttachmentEntity) {
        repo.db.extras().deleteAttachment(a.id)
        file(context, a).delete()
    }

    fun open(context: Context, a: AttachmentEntity) = openFile(context, file(context, a), a.mime)

    private fun openFile(context: Context, f: File, mime: String) {
        if (!f.exists()) { Toast.makeText(context, "Still downloading from Drive. Try again shortly.", Toast.LENGTH_SHORT).show(); return }
        val uri = FileProvider.getUriForFile(context, context.packageName + ".files", f)
        context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

/** A receipt read on the Capture screen, waiting to pre-fill the next "Add transaction" screen. */
object ReceiptDraft {
    data class Draft(val uri: Uri, val merchant: String?, val dateMillis: Long?, val totalPaise: Long?)
    @Volatile var pending: Draft? = null
    fun take(): Draft? = pending.also { pending = null }
}
