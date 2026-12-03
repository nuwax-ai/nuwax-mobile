package com.nuwax.diagnostics

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import kotlin.concurrent.thread

@Suppress("DEPRECATION")
class ExportDiagnosticLogsActivity : Activity() {
    private fun selectedReportIds(): List<String> =
        intent.getStringExtra("reportIds").orEmpty().split('\n').filter { it.isNotEmpty() }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state != null) return
        val ids = selectedReportIds()
        if (ids.isEmpty()) {
            showResult(false)
            finish()
            return
        }
        val archive = ids.size > 1
        val extension = if (archive) "zip" else "log"
        val picker = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            // Android's document picker can replace an unknown .log extension for text/plain.
            type = if (archive) "application/zip" else "application/octet-stream"
            putExtra(Intent.EXTRA_TITLE, "nuwax-diagnostics-${System.currentTimeMillis()}.$extension")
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
        if (resultCode != RESULT_OK || uri == null) {
            if (resultCode == RESULT_OK) showResult(false)
            finish()
            return
        }

        // The picker grants temporary write access to this activity.
        thread(name = "nuwax-diagnostic-export") {
            val saved = DiagnosticLogs.export(this, uri, selectedReportIds())
            runOnUiThread {
                showResult(saved)
                finish()
            }
        }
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
