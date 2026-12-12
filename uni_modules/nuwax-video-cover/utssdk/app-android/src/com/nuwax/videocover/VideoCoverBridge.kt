package com.nuwax.videocover

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

interface VideoCoverCallback { fun onResult(path: String) }

object VideoCoverBridge {
    private val worker = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(4))
    private val main = Handler(Looper.getMainLooper())

    @JvmStatic fun extract(context: Context, source: String, callback: VideoCoverCallback) {
        val directory = File(context.cacheDir, "nuwax-video-cover")
        try { worker.execute {
            var result = ""
            val retriever = MediaMetadataRetriever()
            try {
                if (source.startsWith("http://") || source.startsWith("https://")) {
                    retriever.setDataSource(source, emptyMap<String, String>())
                } else {
                    val prefix = "unifile://usr/"
                    val local = if (source.startsWith(prefix)) {
                        val relative = source.removePrefix(prefix)
                        require(relative.isNotEmpty() && relative.split('/').none { it == ".." })
                        File(context.getExternalFilesDir(null) ?: context.filesDir, relative).absolutePath
                    } else source.removePrefix("file://")
                    retriever.setDataSource(local)
                }
                val frame = if (Build.VERSION.SDK_INT >= 27) {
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
            main.post { callback.onResult(path) }
        } } catch (_: RejectedExecutionException) { main.post { callback.onResult("") } }
    }

    @JvmStatic fun remove(context: Context, path: String) {
        try {
            val root = File(context.cacheDir, "nuwax-video-cover").canonicalFile
            val file = File(path.removePrefix("file://")).canonicalFile
            if (file.parentFile == root) file.delete()
        } catch (_: Exception) {}
    }
}
