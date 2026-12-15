package com.nuwax.diagnostics

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import kotlin.concurrent.thread

@Suppress("DEPRECATION")
class ExportDiagnosticLogsActivity : Activity() {
    private var preparedName: String? = null

    private fun selectedReportIds(): List<String> =
        intent.getStringExtra("reportIds").orEmpty().split('\n').filter { it.isNotEmpty() }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val cachedName = state?.getString(ARCHIVE_NAME)
        if (cachedName != null) {
            // 系统选择器可能已在前台，等收到结果后在导出线程校验缓存。
            preparedName = cachedName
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
                    archive?.let { discardArchive(it.name) }
                } else if (archive == null) {
                    showResult(false)
                    finish()
                } else {
                    preparedName = archive.name
                    openPicker()
                }
            }
        }
    }

    override fun onSaveInstanceState(state: Bundle) {
        preparedName?.let { state.putString(ARCHIVE_NAME, it) }
        super.onSaveInstanceState(state)
    }

    private fun discardArchive(name: String) {
        val app = applicationContext
        thread(name = "nuwax-diagnostic-cleanup") {
            runCatching { DiagnosticLogs.cachedArchive(app, name)?.delete() }
        }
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
            preparedName?.let { discardArchive(it) }
            showResult(false)
            finish()
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != SAVE_REQUEST) return
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) {
            preparedName?.let { discardArchive(it) }
            if (resultCode == RESULT_OK) showResult(false)
            else recordResult(2)
            finish()
            return
        }

        // The picker grants temporary write access to this activity.
        val name = preparedName
        thread(name = "nuwax-diagnostic-export") {
            val saved = runCatching {
                val archive = name?.let { DiagnosticLogs.cachedArchive(this, it) }
                archive != null && DiagnosticLogs.saveArchive(this, uri, archive).also { archive.delete() }
            }.getOrDefault(false)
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
