package com.nuwax.qa.localcrash

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

/** One explicit tap arms one uncaught worker-thread exception for up to two minutes. */
internal object DisconnectedCrashTest {
    private const val USB_STATE = "android.hardware.usb.action.USB_STATE"
    private val filter = IntentFilter(USB_STATE)
    private var armed = false

    @Suppress("UnspecifiedRegisterReceiverFlag")
    fun arm(context: Context): Boolean {
        val app = context.applicationContext
        if (app.registerReceiver(null, filter)?.getBooleanExtra("connected", false) != true) return false
        if (armed) return true
        armed = true
        val active = AtomicBoolean(true)
        val socket = LocalSocket()
        fun disconnected() {
            if (!active.compareAndSet(true, false)) return
            Thread({
                Thread.sleep(160)
                Log.i("NuwaxCrashQA", "Triggering uncaught exception after transport loss")
                triggerOfflineCrash()
            }, "nuwax-offline-crash-test").start()
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action == USB_STATE && !intent.getBooleanExtra("connected", true)) disconnected()
            }
        }
        app.registerReceiver(receiver, filter)
        Thread({
            try {
                socket.use {
                    it.connect(LocalSocketAddress("nuwax_qa_crash_transport"))
                    val input = it.inputStream
                    if (input.read() != 0x51) return@Thread
                    it.outputStream.write(0x41)
                    Log.i("NuwaxCrashQA", "ADB transport witness connected")
                    try {
                        while (input.read() != -1) { /* wait for the ADB transport to close */ }
                    } finally {
                        disconnected()
                    }
                }
            } catch (_: IOException) {
                // The manual physical-disconnect trigger also works without an ADB reverse.
            }
        }, "qa-adb-disconnect").start()
        Handler(Looper.getMainLooper()).postDelayed({
            active.set(false)
            armed = false
            app.unregisterReceiver(receiver)
            try { socket.close() } catch (_: IOException) { }
        }, 120_000)
        return true
    }

    private fun triggerOfflineCrash(): Nothing {
        throw IllegalStateException("NUWAX_BUSINESS_QA_USB_DISCONNECTED")
    }
}
