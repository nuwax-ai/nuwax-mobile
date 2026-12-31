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
import java.io.IOException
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
        connection.connectTimeout = 4000
        connection.readTimeout = 8000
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
    // Stagefright makes many tiny reads while walking MP4 sample tables. Keep the
    // current range in process instead of opening a loopback socket per field.
    // Align with chatVideoRange so a read never spills into a disallowed block.
    private val blockSize = minOf(512L * 1024, (total - 1 + 15) / 16).coerceAtLeast(1)
    private var windowStart = -1L
    private var window = ByteArray(0)

    @Synchronized
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        if (position < 0 || position >= total) return -1
        if (position < windowStart || position >= windowStart + window.size) {
            val start = if (position <= blockSize) 0L else 1 + (position - 1) / blockSize * blockSize
            val end = minOf(total - 1, if (start == 0L) blockSize else start + blockSize - 1)
            val connection = URL(address).openConnection() as HttpURLConnection
            connection.connectTimeout = 4000
            connection.readTimeout = 8000
            connection.setRequestProperty("Range", "bytes=$start-$end")
            try {
                if (connection.responseCode != 206) return -1
                val bytes = ByteArray((end - start + 1).toInt())
                connection.inputStream.use { input ->
                    var count = 0
                    while (count < bytes.size) {
                        val n = input.read(bytes, count, bytes.size - count)
                        if (n <= 0) return -1
                        count += n
                    }
                }
                windowStart = start
                window = bytes
            } catch (_: IOException) {
                // 封面预读到达上限时，本地代理可能已发 206 再断流。和短读一样报告 EOF，
                // 让系统继续使用已读的索引和首帧。不能把未读完的分块写进窗口。
                return -1
            } finally { connection.disconnect() }
        }
        val at = (position - windowStart).toInt()
        val count = minOf(size, window.size - at)
        window.copyInto(buffer, offset, at, at + count)
        return count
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
                // 部分视频的零时刻没有可用同步帧。失败后只让系统再选一次代表帧。
                fun readFrame(time: Long): Bitmap? = try {
                    if (Build.VERSION.SDK_INT >= 27) {
                        retriever.getScaledFrameAtTime(time, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 800, 800)
                    } else {
                        // API 26 没有缩略图接口，重试也不能放宽原图的内存上限。
                        val width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toLongOrNull() ?: 0
                        val height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toLongOrNull() ?: 0
                        if (width <= 0 || height <= 0 || width > 1024L * 1024L / height) null
                        else retriever.getFrameAtTime(time, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                    }
                } catch (_: RuntimeException) { null }
                val frame = if (metadataOnly) null else readFrame(0) ?: readFrame(-1)
                if (frame != null) {
                    try {
                        if ((directory.isDirectory || directory.mkdirs())) {
                            val file = File(directory, "${UUID.randomUUID()}.jpg")
                            try {
                                val saved = FileOutputStream(file).use { out ->
                                    frame.compress(Bitmap.CompressFormat.JPEG, 78, out)
                                }
                                if (saved) result = file.absolutePath
                            } finally { if (result.isEmpty()) file.delete() }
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
