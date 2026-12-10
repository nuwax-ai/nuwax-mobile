package com.nuwax.qa.localcrash

import android.graphics.Typeface
import android.os.Bundle
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import java.io.File
import java.io.IOException

open class CrashLogViewerActivity : ComponentActivity() {
    private var selectedReport: File? = null
    private var pendingExport: File? = null

    private val saveDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("text/plain"),
    ) { destination ->
        val report = pendingExport
        pendingExport = null
        if (destination == null || report == null) return@registerForActivityResult
        val message = try {
            val output = contentResolver.openOutputStream(destination)
                ?: throw IOException("Cannot open document")
            output.use { sink -> report.inputStream().use { it.copyTo(sink) } }
            "崩溃日志已导出"
        } catch (_: IOException) {
            "导出失败，请重新选择保存位置"
        } catch (_: SecurityException) {
            "无法写入所选位置"
        }
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val reports = LocalCrashReports.reports(this)
        val savedName = savedInstanceState?.getString("pending-export")
        pendingExport = reports.firstOrNull { it.name == savedName }

        val margin = (16 * resources.displayMetrics.density).toInt()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(margin, margin, margin, margin)
        }
        content.setOnApplyWindowInsetsListener { view, insets ->
            @Suppress("DEPRECATION")
            view.setPadding(margin, margin + insets.systemWindowInsetTop, margin, margin + insets.systemWindowInsetBottom)
            insets
        }
        val count = TextView(this).apply {
            textSize = 19f
            text = if (reports.isEmpty()) "暂无本地崩溃日志" else "本地崩溃日志 · ${reports.size} 条"
        }
        val selector = Spinner(this).apply {
            adapter = ArrayAdapter(
                this@CrashLogViewerActivity,
                android.R.layout.simple_spinner_dropdown_item,
                reports.map { it.name },
            )
            visibility = if (reports.isEmpty()) View.GONE else View.VISIBLE
        }
        val export = Button(this).apply {
            text = "导出选中的 TXT 日志"
            isEnabled = reports.isNotEmpty()
            setOnClickListener {
                val report = selectedReport ?: return@setOnClickListener
                pendingExport = report
                saveDocument.launch(report.name)
            }
        }
        val preview = TextView(this).apply {
            typeface = Typeface.MONOSPACE
            textSize = 14f
            setTextIsSelectable(true)
        }
        selector.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onNothingSelected(parent: AdapterView<*>) = Unit

            override fun onItemSelected(parent: AdapterView<*>, view: View?, position: Int, id: Long) {
                val report = reports[position]
                selectedReport = report
                preview.text = try {
                    report.readText()
                } catch (_: IOException) {
                    "读取日志失败"
                }
            }
        }

        addTestControls(content)
        content.addView(count)
        content.addView(selector)
        content.addView(export)
        content.addView(
            ScrollView(this).apply { addView(preview) },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f),
        )
        setContentView(content)
    }

    protected open fun addTestControls(content: LinearLayout) = Unit

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("pending-export", pendingExport?.name)
        super.onSaveInstanceState(outState)
    }
}
