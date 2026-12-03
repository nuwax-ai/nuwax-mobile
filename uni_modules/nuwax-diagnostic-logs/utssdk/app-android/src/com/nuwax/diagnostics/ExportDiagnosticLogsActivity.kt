package com.nuwax.diagnostics

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import kotlin.concurrent.thread

@Suppress("DEPRECATION")
class ExportDiagnosticLogsActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state != null) return
        val picker = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "text/plain"
            putExtra(Intent.EXTRA_TITLE, "nuwax-diagnostics-${System.currentTimeMillis()}.txt")
        }
        try {
            startActivityForResult(picker, SAVE_REQUEST)
        } catch (_: Exception) {
            showResult(false)
            finish()
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != SAVE_REQUEST) return
        val uri = data?.data
        if (resultCode == RESULT_OK && uri != null) {
            val context = applicationContext
            val successText = intent.getStringExtra("successText").orEmpty()
            val failureText = intent.getStringExtra("failureText").orEmpty()
            thread(name = "nuwax-diagnostic-export") {
                val saved = DiagnosticLogs.export(context, uri)
                Handler(Looper.getMainLooper()).post {
                    Toast.makeText(context, if (saved) successText else failureText, Toast.LENGTH_SHORT).show()
                }
            }
        } else if (resultCode == RESULT_OK) {
            showResult(false)
        }
        finish()
    }

    private fun showResult(success: Boolean) {
        val key = if (success) "successText" else "failureText"
        val message = intent.getStringExtra(key) ?: return
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    }

    companion object {
        private const val SAVE_REQUEST = 1
    }
}
