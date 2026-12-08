package com.nuwax.qa.localcrash

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.content.Context
import android.os.Build
import android.os.Process
import android.util.AtomicFile
import android.util.Log
import java.io.File
import java.io.OutputStreamWriter
import java.io.PrintWriter
import java.io.Writer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.system.exitProcess

internal object LocalCrashReports {
    private const val MAX_REPORTS = 20
    private const val MAX_REPORT_CHARS = 64 * 1024
    private var saved = false
    private var handler: Thread.UncaughtExceptionHandler? = null

    fun start(app: Application) {
        install(app)
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) = install(app)
            override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityPaused(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
    }

    @Suppress("DEPRECATION")
    fun install(context: Context) {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        if (handler != null && previous === handler) return
        val dir = directory(context)
        val version = context.packageManager.getPackageInfo(context.packageName, 0)
        val versionCode = if (Build.VERSION.SDK_INT >= 28) {
            version.longVersionCode
        } else {
            version.versionCode.toLong()
        }
        val appInfo = "${context.packageName} ${version.versionName} ($versionCode)"
        val device = "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}"
        dir.mkdirs()
        reports(context).drop(MAX_REPORTS).forEach(File::delete)

        handler = Thread.UncaughtExceptionHandler { thread, error ->
            try {
                synchronized(this) {
                    if (saved) return@synchronized
                    val whenCrashed = Date()
                    val file = AtomicFile(File(dir, "crash-${whenCrashed.time}-${Process.myPid()}.txt"))
                    val output = file.startWrite()
                    try {
                        val writer = PrintWriter(
                            LimitedWriter(OutputStreamWriter(output, Charsets.UTF_8)),
                        )
                        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US)
                        writer.println("时间: ${format.format(whenCrashed)}")
                        writer.println("应用: $appInfo")
                        writer.println("设备: $device")
                        writer.println("线程: ${thread.name} (PID ${Process.myPid()})")
                        writer.println()
                        error.printStackTrace(writer)
                        if (writer.checkError()) throw java.io.IOException("Crash report write failed")
                        file.finishWrite(output)
                        saved = true
                    } catch (failure: Throwable) {
                        file.failWrite(output)
                        throw failure
                    }
                }
            } catch (failure: Throwable) {
                Log.w("LocalCrashReports", "Could not save local crash report", failure)
            } finally {
                if (previous != null) {
                    previous.uncaughtException(thread, error)
                } else {
                    Process.killProcess(Process.myPid())
                    exitProcess(10)
                }
            }
        }
        Thread.setDefaultUncaughtExceptionHandler(handler)
    }

    fun reports(context: Context): List<File> =
        directory(context).listFiles()
            .orEmpty()
            .filter { it.isFile && it.name.startsWith("crash-") && it.extension == "txt" }
            .sortedByDescending { it.lastModified() }

    private fun directory(context: Context) = File(context.noBackupFilesDir, "crash-reports")

    private class LimitedWriter(private val output: Writer) : Writer() {
        private var remaining = MAX_REPORT_CHARS

        override fun write(buffer: CharArray, offset: Int, length: Int) {
            if (remaining == 0) return
            val count = minOf(remaining, length)
            output.write(buffer, offset, count)
            remaining -= count
            if (remaining == 0) output.write("\n[堆栈超过大小上限，已截断]\n")
        }

        override fun flush() = output.flush()
        override fun close() = output.close()
    }
}
