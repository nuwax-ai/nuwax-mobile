package com.nuwax.diagnostics

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.util.AtomicFile
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.io.Writer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

object DiagnosticLogs {
    private const val MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000L
    private const val MAX_CRASHES = 20
    private const val MAX_RUNTIME_FILES = 14
    private const val RUNTIME_FILE_BYTES = 32 * 1024
    private const val MAX_CAUSES = 6
    private const val MAX_FRAMES = 80
    private const val ANTISPAM_MS = 10_000L
    private val events = setOf(
        "collection_enabled", "app_ready", "app_foreground", "app_background",
        "app_error", "http_error", "request_failed",
    )
    private val codeName = Regex("[A-Za-z0-9_.$<>-]{1,256}")

    private val lock = Any()
    private val handlingCrash = ThreadLocal<Boolean>()
    private val lastEvents = mutableMapOf<String, Long>()
    private var activeHandler: Thread.UncaughtExceptionHandler? = null
    private var firstHandler: Thread.UncaughtExceptionHandler? = null
    private var handlerInstalled = false
    private var crashSaved = false
    private var runtimeDay = ""
    private var appBuild = ""

    @JvmStatic
    fun prepare(context: Context): Boolean = guarded {
        synchronized(lock) {
            if (!consentFile(context).isFile) return@guarded false
            installHandler(context.applicationContext)
            prune(context, System.currentTimeMillis())
            true
        }
    }

    @JvmStatic
    fun setEnabled(context: Context, enabled: Boolean): Boolean = guarded {
        synchronized(lock) {
            val consent = consentFile(context)
            val directory = reportDirectory(context)
            if (enabled) {
                if (!consent.isFile && !directory.deleteRecursively()) return@guarded false
                if (!directory.isDirectory && !directory.mkdirs()) return@guarded false
                installHandler(context.applicationContext)
                return@guarded consent.isFile || consent.createNewFile()
            }
            if (consent.exists() && !consent.delete()) return@guarded false
            lastEvents.clear()
            runtimeDay = ""
            directory.deleteRecursively()
        }
    }

    @JvmStatic
    fun record(context: Context, event: String, status: Int) {
        if (event !in events) return
        if (event == "http_error" && status !in 400..599) return
        guarded {
            synchronized(lock) {
                if (!consentFile(context).isFile) return@guarded false
                val now = System.currentTimeMillis()
                val elapsed = SystemClock.elapsedRealtime()
                val last = lastEvents[event]
                if (last != null && elapsed - last < ANTISPAM_MS) return@guarded true
                val day = timestamp(now).substring(0, 10)
                val directory = reportDirectory(context)
                if (!directory.isDirectory && !directory.mkdirs()) return@guarded false
                if (day != runtimeDay) {
                    prune(context, now)
                    runtimeDay = day
                }
                if (appBuild.isEmpty()) appBuild = versionCode(context).toString()
                val current = File(directory, "runtime-$day-$appBuild.txt")
                if (current.length() >= RUNTIME_FILE_BYTES) {
                    val previous = File(directory, "runtime-$day-$appBuild-previous.txt")
                    if (previous.exists() && !previous.delete()) return@guarded false
                    if (!current.renameTo(previous)) return@guarded false
                }
                if (!current.exists()) current.writeText(metadata(context) + "\n")
                val code = if (event == "http_error") " status=$status" else ""
                current.appendText("${timestamp(now)} $event$code\n")
                lastEvents[event] = elapsed
                true
            }
        }
    }

    @JvmStatic
    fun hasReports(context: Context): Boolean = guarded {
        synchronized(lock) {
            consentFile(context).isFile && prune(context, System.currentTimeMillis()).isNotEmpty()
        }
    }

    /** Stream a bounded snapshot through the system document picker. */
    fun export(context: Context, uri: Uri): Boolean = guarded {
        val snapshot = synchronized(lock) {
            if (!consentFile(context).isFile) return@guarded false
            prune(context, System.currentTimeMillis()).map { it.name to it.readBytes() }
        }
        if (snapshot.isEmpty()) return@guarded false
        val destination = context.contentResolver.openOutputStream(uri, "wt") ?: return@guarded false
        destination.use { output ->
            output.write((metadata(context) + "\n").toByteArray())
            for ((name, bytes) in snapshot) {
                output.write("\n--- $name ---\n".toByteArray())
                output.write(bytes)
            }
        }
        true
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
                    saveCrash(context, error)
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

    private fun saveCrash(context: Context, error: Throwable) = synchronized(lock) {
        if (crashSaved || !consentFile(context).isFile) return@synchronized
        val now = System.currentTimeMillis()
        val recent = prune(context, now).filter { it.name.startsWith("crash-") }
        recent.dropLast(MAX_CRASHES - 1).forEach { it.delete() }
        val file = AtomicFile(File(reportDirectory(context), "crash-$now-${Process.myPid()}.txt"))
        val output = file.startWrite()
        try {
            writeCrash(context, output, now, error)
            file.finishWrite(output)
            crashSaved = true
        } catch (failure: Throwable) {
            file.failWrite(output)
            throw failure
        }
    }

    private fun writeCrash(context: Context, output: OutputStream, instant: Long, error: Throwable) {
        val writer = output.bufferedWriter(Charsets.UTF_8)
        writer.appendLine("utc=${timestamp(instant)} event=uncaught_exception")
        writer.appendLine(metadata(context))
        var cause: Throwable? = error
        val seen = mutableListOf<Throwable>()
        while (cause != null && seen.size < MAX_CAUSES) {
            val current = cause
            if (seen.any { it === current }) break
            seen.add(current)
            writer.appendLine("exception=${safeName(current.javaClass.name)}")
            current.stackTrace.take(MAX_FRAMES).forEach { frame -> writeFrame(writer, frame) }
            cause = current.cause
        }
        writer.flush()
    }

    private fun writeFrame(writer: Writer, frame: StackTraceElement) {
        val location = safeName(frame.fileName)
        writer.appendLine("  at ${safeName(frame.className)}.${safeName(frame.methodName)}($location:${frame.lineNumber})")
    }

    private fun safeName(value: String?): String = value?.takeIf { codeName.matches(it) } ?: "unknown"

    private fun versionCode(context: Context): Long =
        versionCode(context.packageManager.getPackageInfo(context.packageName, 0))

    @Suppress("DEPRECATION")
    private fun versionCode(info: android.content.pm.PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

    private fun metadata(context: Context): String {
        val app = context.packageManager.getPackageInfo(context.packageName, 0)
        return "package=${context.packageName} version=${app.versionName} build=${versionCode(app)}\n" +
            "device=${Build.MANUFACTURER} ${Build.MODEL} android=${Build.VERSION.RELEASE}"
    }

    private fun timestamp(time: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date(time))

    /** Enforce age and file counts. The returned list is in time order for reading. */
    private fun prune(context: Context, now: Long): List<File> {
        val reports = reportDirectory(context).listFiles().orEmpty()
            .filter { it.isFile && it.extension == "txt" }
            .sortedByDescending { it.lastModified() }
        val oldestDay = timestamp(now - MAX_AGE_MS).substring(0, 10)
        val retainedCrashes = reports.filter {
            it.name.startsWith("crash-") && now - it.lastModified() < MAX_AGE_MS
        }.take(MAX_CRASHES)
        val retainedRuntime = reports.filter {
            it.name.startsWith("runtime-") && it.name.removePrefix("runtime-").take(10) > oldestDay
        }.take(MAX_RUNTIME_FILES)
        val kept = retainedCrashes + retainedRuntime
        (reports - kept.toSet()).forEach { it.delete() }
        return kept.sortedBy { it.lastModified() }
    }

    private fun consentFile(context: Context): File = File(context.noBackupFilesDir, "diagnostic-logs-enabled")
    private fun reportDirectory(context: Context): File = File(context.noBackupFilesDir, "diagnostic-logs")

    private inline fun guarded(operation: () -> Boolean): Boolean = try {
        operation()
    } catch (_: IOException) {
        false
    } catch (_: RuntimeException) {
        false
    }
}
