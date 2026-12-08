package com.nuwax.diagnostics

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import java.io.File
import kotlin.concurrent.thread

@Suppress("DEPRECATION")
class ExportDiagnosticLogsActivity : Activity() {
    private var preparedArchive: File? = null

    private fun selectedReportIds(): List<String> =
        intent.getStringExtra("reportIds").orEmpty().split('\n').filter { it.isNotEmpty() }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val cachedName = state?.getString(ARCHIVE_NAME)
        if (cachedName != null) {
            preparedArchive = DiagnosticLogs.cachedArchive(this, cachedName)
            if (preparedArchive == null) {
                showResult(false)
                finish()
            }
            return
        }
        val ids = selectedReportIds()
        if (ids.isEmpty()) {
            showResult(false)
            finish()
            return
        }
        thread(name = "nuwax-diagnostic-archive") {
            val archive = DiagnosticLogs.prepareArchive(applicationContext, ids)
            runOnUiThread {
                if (isDestroyed || isFinishing) {
                    archive?.delete()
                } else if (archive == null) {
                    showResult(false)
                    finish()
                } else {
                    preparedArchive = archive
                    openPicker()
                }
            }
        }
    }

    override fun onSaveInstanceState(state: Bundle) {
        preparedArchive?.let { state.putString(ARCHIVE_NAME, it.name) }
        super.onSaveInstanceState(state)
    }

    private fun openPicker() {
        val picker = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/zip"
            putExtra(Intent.EXTRA_TITLE, "nuwax-diagnostics-${System.currentTimeMillis()}.zip")
        }
        try {
            startActivityForResult(picker, SAVE_REQUEST)
        } catch (_: Exception) {
            preparedArchive?.delete()
            showResult(false)
            finish()
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != SAVE_REQUEST) return
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) {
            preparedArchive?.delete()
            if (resultCode == RESULT_OK) showResult(false)
            else recordResult(2)
            finish()
            return
        }

        // The picker grants temporary write access to this activity.
        val archive = preparedArchive
        thread(name = "nuwax-diagnostic-export") {
            val saved = archive != null && DiagnosticLogs.saveArchive(this, uri, archive)
            archive?.delete()
            runOnUiThread {
                showResult(saved)
                finish()
            }
        }
    }

    private fun showResult(success: Boolean) {
        recordResult(if (success) 1 else 3)
        val key = if (success) "successText" else "failureText"
        val message = intent.getStringExtra(key) ?: return
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    }

    private fun recordResult(status: Int) {
        DiagnosticLogs.record(this, "custom.diagnostics.export.finished", status,
            "subpackages/pages/diagnostic-logs/diagnostic-logs", System.currentTimeMillis(), "",
            "files=${selectedReportIds().size}")
    }

    companion object {
        private const val SAVE_REQUEST = 1
        private const val ARCHIVE_NAME = "preparedArchive"
    }
}
