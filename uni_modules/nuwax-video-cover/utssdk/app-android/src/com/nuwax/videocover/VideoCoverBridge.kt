package com.nuwax.videocover

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

private class LoopbackMediaSource(private val address: String) : MediaDataSource() {
    private val total: Long
    init {
        val connection = URL(address).openConnection() as HttpURLConnection
        connection.connectTimeout = 15000
        connection.readTimeout = 15000
        connection.setRequestProperty("Range", "bytes=0-0")
        try {
            check(connection.responseCode == 206)
            val range = connection.getHeaderField("Content-Range") ?: error("Missing content range")
            check(range.startsWith("bytes 0-0/"))
            total = range.substringAfterLast('/').toLong()
            check(total > 0)
        } finally { connection.disconnect() }
    }
    override fun getSize(): Long = total
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (position < 0 || position >= total) return -1
        if (size == 0) return 0
        val end = minOf(total - 1, position + size - 1)
        val connection = URL(address).openConnection() as HttpURLConnection
        connection.connectTimeout = 15000
        connection.readTimeout = 15000
        connection.setRequestProperty("Range", "bytes=$position-$end")
        return try {
            check(connection.responseCode == 206)
            connection.inputStream.use { input ->
                var count = 0
                val needed = (end - position + 1).toInt()
                while (count < needed) {
                    val n = input.read(buffer, offset + count, needed - count)
                    if (n < 0) break
                    count += n
                }
                if (count == 0) -1 else count
            }
        } finally { connection.disconnect() }
    }
    override fun close() {}
}

interface VideoCoverCallback { fun onResult(path: String, seconds: Double) }

object VideoCoverBridge {
    private val worker = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(4))
    private val main = Handler(Looper.getMainLooper())

    @JvmStatic fun extract(context: Context, source: String, metadataOnly: Boolean, callback: VideoCoverCallback) {
        val directory = File(context.cacheDir, "nuwax-video-cover")
        try { worker.execute {
            var result = ""
            var seconds = 0.0
            val retriever = MediaMetadataRetriever()
            try {
                if (source.startsWith("http://127.0.0.1:")) {
                    retriever.setDataSource(LoopbackMediaSource(source))
                } else if (source.startsWith("http://") || source.startsWith("https://")) {
                    retriever.setDataSource(source, emptyMap<String, String>())
                } else if (source.startsWith("content://")) {
                    retriever.setDataSource(context, Uri.parse(source))
                } else {
                    val prefix = "unifile://usr/"
                    val local = if (source.startsWith(prefix)) {
                        val relative = source.removePrefix(prefix)
                        require(relative.isNotEmpty() && relative.split('/').none { it == ".." })
                        File(context.getExternalFilesDir(null) ?: context.filesDir, relative).absolutePath
                    } else source.removePrefix("file://")
                    retriever.setDataSource(local)
                }
                val ms = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                seconds = ms.coerceAtLeast(0L) / 1000.0
                val frame = if (metadataOnly) null else if (Build.VERSION.SDK_INT >= 27) {
                    retriever.getScaledFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 320, 320)
                } else {
                    // API 26 has no scaled extraction; cap the source to bound the bitmap.
                    val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toLongOrNull() ?: 0
                    val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toLongOrNull() ?: 0
                    if (width <= 0 || height <= 0 || width * height > 1024L * 1024L) null
                    else retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                }
                if (frame != null) {
                    try {
                        if ((directory.isDirectory || directory.mkdirs())) {
                            val file = File(directory, "${UUID.randomUUID()}.jpg")
                            FileOutputStream(file).use { out ->
                                if (frame.compress(Bitmap.CompressFormat.JPEG, 78, out)) result = file.absolutePath
                            }
                            if (result.isEmpty()) file.delete()
                        }
                    } finally { frame.recycle() }
                }
            } catch (_: Exception) {
                // Network, expired URL or unsupported codec: caller retains the play placeholder.
            } finally {
                try { retriever.release() } catch (_: Exception) {}
            }
            val path = result
            main.post { callback.onResult(path, seconds) }
        } } catch (_: RejectedExecutionException) { main.post { callback.onResult("", 0.0) } }
    }

    @JvmStatic fun remove(context: Context, path: String) {
        try {
            val root = File(context.cacheDir, "nuwax-video-cover").canonicalFile
            val file = File(path.removePrefix("file://")).canonicalFile
            if (file.parentFile == root) file.delete()
        } catch (_: Exception) {}
    }
}
