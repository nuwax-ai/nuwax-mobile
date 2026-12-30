package com.nuwax.diagnostics

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.system.ErrnoException
import android.system.Os
import android.text.format.Formatter
import android.util.AtomicFile
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.FutureTask
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.json.JSONArray
import org.json.JSONObject

object DiagnosticLogs {
    private const val MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000L
    private const val MAX_CRASHES = 20
    private const val MAX_RUNTIME_FILES = 14
    // 同一天同一构建保留当前段与上一段，避免密集点击后去设置导出时已覆盖现场。
    private const val RUNTIME_FILE_BYTES = 1024 * 1024
    private const val MAX_EXPORT_BYTES = 8 * 1024 * 1024L
    private const val MAX_CAUSES = 6
    private const val MAX_FRAMES = 80
    private const val MAX_ERROR_FRAMES = 16
    private const val MAX_CRASH_TIMELINE_EVENTS = 40
    private const val ANTISPAM_MS = 10_000L
    private const val MAX_RECENT_EVENTS = 128
    private const val MAX_PENDING_EVENTS = 512
    private const val DRAIN_TIMEOUT_MS = 2000L
    private val events = setOf(
        "collection_enabled", "app_ready", "app_foreground", "app_background", "app_memory_warning",
        "page_load", "page_show", "page_error", "app_error", "http_error", "request_failed",
        "auth_request_4010", "auth_request_4011", "auth_request_im_10401", "auth_request_im_10402",
    )
    private val codeName = Regex("[A-Za-z0-9_.$<>-]{1,256}")
    private val customEvent = Regex("custom(?:_error)?\\.[A-Za-z][A-Za-z0-9_.-]{0,63}")
    private val pageRoute = Regex("/?(?:pages|subpackages)/[A-Za-z0-9_/-]{1,160}")
    private val failedAllocation = Regex("^Failed to allocate a ([0-9]{1,18}) byte allocation(?: |$)")

    private val lock = Any()
    private val collectionGeneration = AtomicLong(0)
    private val droppedEvents = AtomicInteger(0)
    // 业务线程只提交事件；有界队列满时丢弃日志，不阻塞消息或通话。
    private val writer by lazy {
        ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(MAX_PENDING_EVENTS),
            { task -> Thread({
                runCatching { Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND) }
                task.run()
            }, "nuwax-diagnostic-writer").apply { isDaemon = true } },
            ThreadPoolExecutor.AbortPolicy()).apply { prestartCoreThread() }
    }
    private val handlingCrash = ThreadLocal<Boolean>()
    private val lastEvents = mutableMapOf<String, Long>()
    private val crashTimeline = ArrayDeque<String>()
    private var activeHandler: Thread.UncaughtExceptionHandler? = null
    private var firstHandler: Thread.UncaughtExceptionHandler? = null
    private var handlerInstalled = false
    private var crashSaved = false
    private var runtimeDay = ""
    private var appBuild = ""
    private var appMetadata = ""

    @JvmStatic
    fun prepare(context: Context): Boolean = guarded {
        if (Looper.myLooper() == Looper.getMainLooper()) return@guarded false
        synchronized(lock) {
            if (!consentFile(context).isFile) return@guarded false
            // 在后台完成写线程首次创建，消息、来电等首条事件无需启动线程。
            writer.prestartCoreThread()
            installHandler(context.applicationContext)
            cacheMetadata(context)
            prune(context, System.currentTimeMillis())
            true
        }
    }

    @JvmStatic
    fun setEnabled(context: Context, enabled: Boolean): Boolean = guarded {
        if (Looper.myLooper() == Looper.getMainLooper()) return@guarded false
        synchronized(lock) {
            val consent = consentFile(context)
            val directory = reportDirectory(context)
            if (enabled) {
                val alreadyEnabled = consent.isFile
                if (!alreadyEnabled && !directory.deleteRecursively()) return@guarded false
                if (!directory.isDirectory && !directory.mkdirs()) return@guarded false
                writer.prestartCoreThread()
                installHandler(context.applicationContext)
                if (alreadyEnabled) return@guarded true
                if (!consent.createNewFile()) return@guarded false
                collectionGeneration.incrementAndGet()
                return@guarded true
            }
            if (consent.exists() && !consent.delete()) return@guarded false
            collectionGeneration.incrementAndGet()
            droppedEvents.set(0)
            lastEvents.clear()
            crashTimeline.clear()
            runtimeDay = ""
            directory.deleteRecursively()
        }
    }

    // Called on the diagnostic IO dispatcher. Debug.getPss() must stay off the UI thread.
    @JvmStatic
    fun memorySnapshot(): String {
        val runtime = Runtime.getRuntime()
        val used = (runtime.totalMemory() - runtime.freeMemory()) / 1024
        val native = android.os.Debug.getNativeHeapAllocatedSize() / 1024
        val pss = runCatching { android.os.Debug.getPss() }.getOrDefault(0L)
        return "java_used_kb=$used java_limit_kb=${runtime.maxMemory() / 1024} native_alloc_kb=$native" +
            if (pss > 0) " pss_kb=$pss" else ""
    }

    @JvmStatic
    fun record(context: Context, event: String, status: Int, route: String, now: Long, errorSummary: String, measurements: String) {
        val generation = collectionGeneration.get()
        try {
            val appContext = context.applicationContext
            val task = Runnable {
                try {
                    if (generation == collectionGeneration.get()) {
                        val dropped = droppedEvents.getAndSet(0)
                        if (dropped > 0) writeRecord(appContext, "custom.diagnostics.queue_overflow", 0, "", now, "", "count=$dropped", generation)
                        writeRecord(appContext, event, status, route, now, errorSummary, measurements, generation)
                    }
                } catch (_: Throwable) {
                    // 诊断线程异常不能触发进程的未捕获异常处理。
                }
            }
            if (!writer.queue.offer(task) && generation == collectionGeneration.get()) droppedEvents.incrementAndGet()
        } catch (_: Throwable) {
            if (generation == collectionGeneration.get()) droppedEvents.incrementAndGet()
        }
    }

    /** 仅供后台列表、删除和导出使用，避免主线程等待队列或后续文件锁。 */
    private fun awaitPendingRecords(): Boolean {
        if (Looper.myLooper() == Looper.getMainLooper()) return false
        return try {
            val barrier = FutureTask { Unit }
            if (!writer.queue.offer(barrier, DRAIN_TIMEOUT_MS, TimeUnit.MILLISECONDS)) return false
            barrier.get(DRAIN_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun writeRecord(context: Context, event: String, status: Int, route: String, now: Long, errorSummary: String, measurements: String, generation: Long) {
        if (event !in events && !customEvent.matches(event)) return
        if (event == "http_error" && status !in 400..599) return
        guarded {
            synchronized(lock) {
                if (generation != collectionGeneration.get()) return@guarded false
                if (!consentFile(context).isFile) return@guarded false
                val page = route.takeIf { pageRoute.matches(it) }?.removePrefix("/") ?: ""
                val key = "$event|$page|$status|${errorSummary.hashCode()}"
                val throttle = event != "page_load" && event != "page_show" && !event.startsWith("custom.")
                val elapsed = SystemClock.elapsedRealtime()
                if (throttle) {
                    val last = lastEvents[key]
                    if (last != null && elapsed - last < ANTISPAM_MS) return@guarded true
                    if (lastEvents.size >= MAX_RECENT_EVENTS) {
                        lastEvents.entries.removeAll { elapsed - it.value >= ANTISPAM_MS }
                        if (lastEvents.size >= MAX_RECENT_EVENTS) return@guarded true
                    }
                }
                val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(now))
                val directory = reportDirectory(context)
                if (!directory.isDirectory && !directory.mkdirs()) return@guarded false
                if (day != runtimeDay) {
                    prune(context, now)
                    runtimeDay = day
                }
                cacheMetadata(context)
                val current = File(directory, "runtime-$day-$appBuild.log")
                if (current.length() >= RUNTIME_FILE_BYTES) {
                    val previous = File(directory, "runtime-$day-$appBuild-previous.log")
                    if (previous.exists() && !previous.delete()) return@guarded false
                    if (!current.renameTo(previous)) return@guarded false
                }
                if (!current.exists()) current.writeText(appMetadata + "\n")
                val code = if (status != 0) " status=$status" else ""
                val location = if (page.isNotEmpty()) " route=$page" else ""
                val values = if (measurements.isNotEmpty()) " $measurements" else ""
                val timelineEntry = "${timestamp(now)} $event$code$location$values"
                current.appendText("$timelineEntry\n$errorSummary")
                if (crashTimeline.size == MAX_CRASH_TIMELINE_EVENTS) crashTimeline.removeFirst()
                crashTimeline.addLast(timelineEntry)
                if (throttle) lastEvents[key] = elapsed
                true
            }
        }
    }

    @JvmStatic
    fun describeError(error: Any?): String {
        if (error == null) return ""
        return buildString {
            appendLine("  exception=${safeName(error.javaClass.name)}")
            if (error is Throwable) {
                error.stackTrace.take(MAX_ERROR_FRAMES).forEach { appendLine(formatFrame(it)) }
            }
        }
    }

    @JvmStatic
    fun listReports(context: Context): String = guarded("[]") {
        if (!awaitPendingRecords()) return@guarded "[]"
        synchronized(lock) {
            if (!consentFile(context).isFile) return@guarded "[]"
            val reports = JSONArray()
            val localFormat = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
            for (file in prune(context, System.currentTimeMillis()).asReversed()) {
                val crash = file.name.startsWith("crash-")
                val localTime = localFormat.format(Date(file.lastModified()))
                reports.put(
                    JSONObject()
                        .put("id", reportId(file))
                        .put("name", exportName(file))
                        .put("day", localTime.substringBefore(' '))
                        .put("crash", crash)
                        .put("time", localTime.substringAfter(' '))
                        .put("size", Formatter.formatShortFileSize(context, file.length())),
                )
            }
            reports.toString()
        }
    }

    /** A retained runtime file keeps its identity when rotated to a -previous file. */
    private fun reportId(file: File): String {
        val info = Os.stat(file.absolutePath)
        val logName = file.nameWithoutExtension.removeSuffix("-previous")
        return "$logName:${file.extension}:${info.st_dev}:${info.st_ino}"
    }

    private fun exportName(file: File): String =
        if (file.extension == "txt") "${file.nameWithoutExtension}-legacy.log" else file.name

    private fun selectedFiles(context: Context, requested: List<String>): List<File>? {
        if (!consentFile(context).isFile || requested.size !in 1..(MAX_CRASHES + MAX_RUNTIME_FILES)) return null
        val ids = requested.toSet()
        if (ids.size != requested.size) return null
        val files = prune(context, System.currentTimeMillis()).filter { reportId(it) in ids }
        return files.takeIf { it.size == ids.size }
    }

    @JvmStatic
    fun deleteReports(context: Context, encodedIds: String): Boolean = guarded {
        if (!awaitPendingRecords()) return@guarded false
        synchronized(lock) {
            val files = selectedFiles(context, encodedIds.split('\n')) ?: return@guarded false
            var deleted = true
            for (file in files) {
                if (!file.delete()) deleted = false
                else if (file.name.startsWith("runtime-")) crashTimeline.clear()
            }
            deleted
        }
    }

    private fun archiveCache(context: Context): File = File(context.cacheDir, "nuwax-diagnostics-export")

    fun cachedArchive(context: Context, name: String): File? {
        if (!Regex("nuwax-diagnostics--?[0-9]+\\.zip").matches(name)) return null
        return File(archiveCache(context), name).takeIf { it.isFile && it.length() > 0L }
    }

    /** Build the archive before the system picker can create a destination file. */
    fun prepareArchive(context: Context, selectedIds: List<String>): File? = guarded<File?>(null) {
        if (!awaitPendingRecords()) return@guarded null
        val snapshot = synchronized(lock) {
            val files = selectedFiles(context, selectedIds) ?: return@guarded null
            if (files.any { it.length() == 0L } || files.sumOf { it.length() } > MAX_EXPORT_BYTES) return@guarded null
            files.map { exportName(it) to it.readBytes() }
        }
        val cache = archiveCache(context)
        if (!cache.isDirectory && !cache.mkdirs() && !cache.isDirectory) return@guarded null
        val expiry = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
        cache.listFiles().orEmpty().filter { it.isFile && it.lastModified() < expiry }.forEach { it.delete() }
        val archive = File.createTempFile("nuwax-diagnostics-", ".zip", cache)
        var ready = false
        try {
            ZipOutputStream(archive.outputStream()).use { output ->
                output.putNextEntry(ZipEntry("nuwax-diagnostics.log"))
                for ((name, bytes) in snapshot) {
                    output.write("===== $name =====\n".toByteArray(Charsets.UTF_8))
                    output.write(bytes)
                    output.write("\n\n".toByteArray(Charsets.UTF_8))
                }
                output.closeEntry()
            }
            ready = archive.length() > 0L
            archive.takeIf { ready }
        } finally {
            if (!ready) archive.delete()
        }
    }

    fun saveArchive(context: Context, uri: Uri, archive: File): Boolean = guarded {
        if (!consentFile(context).isFile || !archive.isFile) return@guarded false
        val expected = archive.length()
        if (expected == 0L) return@guarded false
        archive.inputStream().use { source ->
            val destination = context.contentResolver.openOutputStream(uri, "wt") ?: return@guarded false
            destination.use { source.copyTo(it) == expected }
        }
    }

    /** Reinstall after framework/SDK startup while preserving the platform's exception path. */
    private fun installHandler(context: Context) {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        if (handlerInstalled && previous === activeHandler) return
        if (!handlerInstalled) {
            firstHandler = previous
            handlerInstalled = true
        }
        val wrapper = Thread.UncaughtExceptionHandler { thread, error ->
            if (handlingCrash.get() == true) {
                delegate(firstHandler, thread, error)
            } else {
                handlingCrash.set(true)
                try {
                    saveCrash(context, thread, error)
                } catch (_: Throwable) {
                    // Even a full disk or a damaged report must preserve normal crash handling.
                } finally {
                    try {
                        delegate(previous, thread, error)
                    } finally {
                        handlingCrash.remove()
                    }
                }
            }
        }
        Thread.setDefaultUncaughtExceptionHandler(wrapper)
        activeHandler = wrapper
    }

    private fun delegate(handler: Thread.UncaughtExceptionHandler?, thread: Thread, error: Throwable) {
        if (handler != null) handler.uncaughtException(thread, error)
        else Process.killProcess(Process.myPid())
    }

    private fun saveCrash(context: Context, thread: Thread, error: Throwable) = synchronized(lock) {
        if (crashSaved || !consentFile(context).isFile) return@synchronized
        val now = System.currentTimeMillis()
        // Startup and export also prune retained reports. Avoid sorting and deleting on a depleted heap.
        if (error !is OutOfMemoryError) {
            val recent = prune(context, now).filter { it.name.startsWith("crash-") }
            recent.dropLast(MAX_CRASHES - 1).forEach { it.delete() }
        }
        val file = AtomicFile(File(reportDirectory(context), "crash-$now-${Process.myPid()}.log"))
        val output = file.startWrite()
        try {
            writeCrash(context, output, now, thread, error)
            file.finishWrite(output)
            crashSaved = true
        } catch (failure: Throwable) {
            file.failWrite(output)
            throw failure
        }
    }

    private fun writeCrash(context: Context, output: OutputStream, instant: Long, thread: Thread, error: Throwable) {
        val writer = output.bufferedWriter(Charsets.UTF_8)
        writer.appendLine("time=${timestamp(instant)} event=uncaught_exception")
        writer.appendLine(appMetadata.ifEmpty { "package=${context.packageName}\n${deviceMetadata()}" })
        val runtime = Runtime.getRuntime()
        val heapUsed = (runtime.totalMemory() - runtime.freeMemory()).coerceAtLeast(0)
        val heapLimit = runtime.maxMemory()
        val threadKind = when {
            thread === Looper.getMainLooper()?.thread -> "main"
            thread.name.startsWith("binder:", ignoreCase = true) -> "binder"
            else -> "worker"
        }
        writer.append("crash_context thread=$threadKind java_heap_used_kb=${heapUsed / 1024} java_heap_limit_kb=${heapLimit / 1024}")
        writer.append(" java_heap_available_kb=${(heapLimit - heapUsed).coerceAtLeast(0) / 1024}")
        if (error is OutOfMemoryError) {
            val bytes = error.message?.let { failedAllocation.find(it)?.groupValues?.get(1) }
            if (bytes != null) writer.append(" oom_requested_bytes=$bytes")
        }
        writer.appendLine()
        var cause: Throwable? = error
        val seen = mutableListOf<Throwable>()
        while (cause != null && seen.size < MAX_CAUSES) {
            val current = cause
            if (seen.any { it === current }) break
            seen.add(current)
            writer.appendLine("exception=${safeName(current.javaClass.name)}")
            current.stackTrace.take(MAX_FRAMES).forEach { frame -> writer.appendLine(formatFrame(frame)) }
            cause = current.cause
        }
        if (crashTimeline.isNotEmpty()) {
            writer.appendLine()
            writer.appendLine("[recent_events_before_crash]")
            crashTimeline.forEach { writer.appendLine(it) }
        }
        writer.flush()
    }

    private fun formatFrame(frame: StackTraceElement): String {
        val location = safeName(frame.fileName)
        return "  at ${safeName(frame.className)}.${safeName(frame.methodName)}($location:${frame.lineNumber})"
    }

    private fun safeName(value: String?): String = value?.takeIf { codeName.matches(it) } ?: "unknown"

    @Suppress("DEPRECATION")
    private fun versionCode(info: android.content.pm.PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

    private fun cacheMetadata(context: Context) {
        if (appMetadata.isNotEmpty()) return
        val app = context.packageManager.getPackageInfo(context.packageName, 0)
        appBuild = versionCode(app).toString()
        appMetadata = "package=${context.packageName} version=${app.versionName} build=$appBuild\n${deviceMetadata()}"
    }

    private fun deviceMetadata(): String = "device=${Build.MANUFACTURER} ${Build.MODEL} android=${Build.VERSION.RELEASE}"

    private fun eventTimeFormat(): SimpleDateFormat =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US)

    private fun timestamp(time: Long): String = eventTimeFormat().format(Date(time))

    /** Enforce age and file counts. The returned list is in time order for reading. */
    private fun prune(context: Context, now: Long): List<File> {
        val reports = reportDirectory(context).listFiles().orEmpty()
            .filter { it.isFile && (it.extension == "log" || it.extension == "txt") }
            .sortedByDescending { it.lastModified() }
        val retainedCrashes = reports.filter {
            it.name.startsWith("crash-") && now - it.lastModified() < MAX_AGE_MS
        }.take(MAX_CRASHES)
        val retainedRuntime = reports.filter {
            it.name.startsWith("runtime-") && now - it.lastModified() < MAX_AGE_MS
        }.take(MAX_RUNTIME_FILES)
        val kept = retainedCrashes + retainedRuntime
        (reports - kept.toSet()).forEach { it.delete() }
        return kept.sortedBy { it.lastModified() }
    }

    private fun consentFile(context: Context): File = File(context.noBackupFilesDir, "diagnostic-logs-enabled")
    private fun reportDirectory(context: Context): File = File(context.noBackupFilesDir, "diagnostic-logs")

    private inline fun guarded(operation: () -> Boolean): Boolean = guarded(false, operation)

    private inline fun <T> guarded(fallback: T, operation: () -> T): T = try {
        operation()
    } catch (_: IOException) {
        fallback
    } catch (_: RuntimeException) {
        fallback
    } catch (_: ErrnoException) {
        fallback
    }
}
