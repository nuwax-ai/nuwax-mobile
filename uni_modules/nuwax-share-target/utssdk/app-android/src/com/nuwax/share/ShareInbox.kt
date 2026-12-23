package com.nuwax.share

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.MimeTypeMap
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Locale
import java.util.UUID

/**
 * 第三方 App 分享到女娲伙伴的 Android 收件箱。
 *
 * 收件箱只放在应用私有 filesDir/share-inbox 下，不依赖外部存储权限。
 * ShareTargetActivity 在 Activity 存活期间调用 writeFromIntent 完成 URI 复制并原子写 manifest，
 * 再由 JS 侧 listPendingShares 读取、im-forward 页发送完成后 finishShare 清理。
 */
@Suppress("DEPRECATION")
object ShareInbox {
    private const val TAG = "NuwaxShareInbox"
    private const val INBOX_DIR = "share-inbox"
    private const val SCHEMA_VERSION = 1
    private const val MAX_ITEMS = 10
    private const val MAX_TEXT_LENGTH = 20000
    private const val MAX_SINGLE_BYTES = 50L * 1024 * 1024
    private const val MAX_TOTAL_BYTES = 100L * 1024 * 1024
    private const val STALE_MS = 7L * 24 * 60 * 60 * 1000
    private val SAFE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")

    private fun inboxRoot(context: Context): File = File(context.filesDir, INBOX_DIR)

    /** 极轻量的同步探测：冷启动时用于决定是否先隐藏主界面、直接进入 im-forward，避免消息页闪一下。 */
    @JvmStatic
    fun hasPendingShare(context: Context): Boolean {
        val dirs = inboxRoot(context).listFiles() ?: return false
        for (dir in dirs) {
            if (!dir.isDirectory || !SAFE_ID.matches(dir.name)) continue
            if (File(dir, "manifest.json").isFile) return true
        }
        return false
    }

    @JvmStatic
    fun listPendingShares(context: Context): String {
        cleanupStale(context)
        val root = inboxRoot(context)
        if (!root.isDirectory) return "[]"
        val entries = ArrayList<Pair<Long, JSONObject>>()
        val dirs = root.listFiles() ?: return "[]"
        for (dir in dirs) {
            if (!dir.isDirectory || !SAFE_ID.matches(dir.name)) continue
            val manifestFile = File(dir, "manifest.json")
            if (!manifestFile.isFile) continue
            try {
                val manifest = JSONObject(manifestFile.readText())
                if (manifest.optInt("schemaVersion", 0) != SCHEMA_VERSION) continue
                val id = manifest.optString("id", "")
                if (id != dir.name || !SAFE_ID.matches(id)) continue
                val createdAt = manifest.optLong("createdAt", 0L)
                val rawItems = manifest.optJSONArray("items") ?: continue
                val outItems = JSONArray()
                for (i in 0 until rawItems.length()) {
                    val item = rawItems.optJSONObject(i) ?: continue
                    val kind = item.optString("kind", "")
                    when (kind) {
                        "text", "markdown" -> {
                            val text = item.optString("text", "")
                            if (text.isEmpty()) continue
                            outItems.put(JSONObject().put("kind", kind).put("text", text))
                        }
                        "url" -> {
                            val url = item.optString("url", "")
                            if (url.isEmpty()) continue
                            val out = JSONObject().put("kind", "url").put("url", url)
                            val text = item.optString("text", "")
                            if (text.isNotEmpty()) out.put("text", text)
                            outItems.put(out)
                        }
                        "image", "video", "audio", "file" -> {
                            val rel = item.optString("localPath", "")
                            if (!isSafeRelativePath(rel)) continue
                            val source = File(dir, rel)
                            if (!source.isFile) continue
                            val out = JSONObject()
                                .put("kind", item.optString("kind", "file"))
                                .put("localPath", source.absolutePath)
                                .put("fileName", item.optString("fileName", source.name))
                                .put("mime", item.optString("mime", "application/octet-stream"))
                                .put("size", item.optLong("size", source.length()))
                            outItems.put(out)
                        }
                    }
                }
                if (outItems.length() == 0) continue
                val payload = JSONObject()
                    .put("id", id)
                    .put("createdAt", createdAt)
                    .put("items", outItems)
                val shareAction = manifest.optString("action", "")
                if (shareAction == "forward" || shareAction == "favorite") payload.put("action", shareAction)
                val sourceAppId = manifest.optString("sourceAppId", "")
                if (sourceAppId.isNotEmpty()) payload.put("sourceAppId", sourceAppId)
                val sourceAppName = manifest.optString("sourceAppName", "")
                if (sourceAppName.isNotEmpty()) payload.put("sourceAppName", sourceAppName)
                entries.add(Pair(createdAt, payload))
            } catch (error: Exception) {
                Log.w(TAG, "skip broken share manifest ${dir.name}: ${error.javaClass.simpleName}")
            }
        }
        entries.sortBy { it.first }
        val array = JSONArray()
        for (entry in entries) array.put(entry.second)
        return array.toString()
    }

    @JvmStatic
    fun finishShare(context: Context, id: String, deleteFiles: Boolean) {
        if (!SAFE_ID.matches(id)) return
        if (!deleteFiles) return
        val dir = File(inboxRoot(context), id)
        runCatching { dir.deleteRecursively() }
            .onFailure { Log.w(TAG, "finishShare cleanup failed: ${it.javaClass.simpleName}") }
    }

    @JvmStatic
    fun cleanupStale(context: Context) {
        val cutoff = System.currentTimeMillis() - STALE_MS
        val dirs = inboxRoot(context).listFiles() ?: return
        for (dir in dirs) {
            if (!dir.isDirectory) {
                runCatching { dir.delete() }
                continue
            }
            if (dir.lastModified() < cutoff) {
                runCatching { dir.deleteRecursively() }
            }
        }
    }

    @JvmStatic
    fun returnToSourceApp(activity: Activity?, sourceAppId: String): Boolean {
        if (activity == null) return false
        val appContext = activity.applicationContext
        Log.i(TAG, "returnToSourceApp source=$sourceAppId activity=${activity.javaClass.name} finishing=${activity.isFinishing}")
        if (sourceAppId.isNotEmpty()) {
            val launched = runCatching {
                val launch = appContext.packageManager.getLaunchIntentForPackage(sourceAppId)
                Log.i(TAG, "returnToSourceApp launch=$launch")
                if (launch != null) {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
                    appContext.startActivity(launch)
                    true
                } else {
                    false
                }
            }.onFailure {
                Log.w(TAG, "returnToSourceApp launch failed: ${it.javaClass.simpleName} ${it.message}")
            }.getOrDefault(false)
            if (launched) return true
        }
        // 来源包不可用时，必须在仍存活的页面上退回/结束任务；转发页已开始返回时 Activity 可能 finishing。
        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed) {
                Log.w(TAG, "returnToSourceApp fallback skipped: activity finishing/destroyed")
                return@runOnUiThread
            }
            val moved = runCatching { activity.moveTaskToBack(true) }.getOrDefault(false)
            Log.i(TAG, "returnToSourceApp moveTaskToBack=$moved")
            if (!moved) {
                runCatching { activity.finishAndRemoveTask() }
            }
        }
        return true
    }

    @JvmStatic
    fun writeFromIntent(context: Context, intent: Intent, sourceAppId: String = "", sourceAppName: String = ""): Boolean {
        val action = intent.action ?: return false
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return false
        cleanupStale(context)

        val shareId = UUID.randomUUID().toString()
        val dir = File(inboxRoot(context), shareId)
        val filesDir = File(dir, "files")
        if (!filesDir.mkdirs() && !filesDir.isDirectory) return false

        val items = JSONArray()
        var totalBytes = 0L

        val textRaw = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim() ?: ""
        val subjectRaw = (intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()
            ?: intent.getCharSequenceExtra(Intent.EXTRA_TITLE)?.toString())?.trim() ?: ""
        val text = when {
            textRaw.isNotEmpty() -> textRaw
            subjectRaw.isNotEmpty() -> subjectRaw
            else -> ""
        }
        val htmlRaw = intent.getCharSequenceExtra(Intent.EXTRA_HTML_TEXT)?.toString().orEmpty()
        if (text.isNotEmpty() || htmlRaw.isNotEmpty()) {
            val markdown = intent.type == "text/markdown"
            val urlPattern = Regex("""https?://[^\s<>"']+""", RegexOption.IGNORE_CASE)
            val urlMatch = if (markdown) null else urlPattern.find(text)?.value
                ?: Regex("""href\s*=\s*["'](https?://[^\s<>"']+)""", RegexOption.IGNORE_CASE)
                    .find(htmlRaw)?.groupValues?.get(1)?.replace("&amp;", "&")
            val shareUrl = urlMatch?.trimEnd('，', '。', '；', '！', '、', '）', '】', '》')
            if (!shareUrl.isNullOrEmpty()) {
                val title = subjectRaw.ifEmpty { text.replace(urlMatch ?: shareUrl, "").trim() }
                val urlItem = JSONObject().put("kind", "url").put("url", shareUrl.take(MAX_TEXT_LENGTH))
                if (title.isNotEmpty()) urlItem.put("text", title.take(MAX_TEXT_LENGTH))
                items.put(urlItem)
            } else if (text.isNotEmpty()) {
                items.put(JSONObject().put("kind", if (markdown) "markdown" else "text").put("text", text.take(MAX_TEXT_LENGTH)))
            }
        }

        val uris = LinkedHashSet<String>()
        val candidateUris = ArrayList<Uri>()
        if (action == Intent.ACTION_SEND) {
            val single: Uri? = if (Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
            }
            if (single != null) candidateUris.add(single)
        } else {
            val many: ArrayList<Uri>? = if (Build.VERSION.SDK_INT >= 33) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
            }
            if (many != null) candidateUris.addAll(many)
        }
        val clip = intent.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i).uri?.let { candidateUris.add(it) }
            }
        }

        for (uri in candidateUris) {
            if (items.length() >= MAX_ITEMS) break
            if (!uris.add(uri.toString())) continue
            val copied = copyUri(context, uri, filesDir, totalBytes, intent.type) ?: continue
            totalBytes += copied.second
            items.put(JSONObject()
                .put("kind", copied.first.kind)
                .put("fileName", copied.first.displayName)
                .put("mime", copied.first.mime)
                .put("size", copied.second)
                .put("localPath", "files/${copied.first.storedName}"))
        }

        if (items.length() == 0) {
            runCatching { dir.deleteRecursively() }
            return false
        }

        return try {
            val manifest = JSONObject()
                .put("schemaVersion", SCHEMA_VERSION)
                .put("id", shareId)
                .put("createdAt", System.currentTimeMillis())
                .put("items", items)
            if (sourceAppId.isNotEmpty()) manifest.put("sourceAppId", sourceAppId)
            if (sourceAppName.isNotEmpty()) manifest.put("sourceAppName", sourceAppName)
            val tmp = File(dir, "manifest.json.tmp")
            val target = File(dir, "manifest.json")
            tmp.writeText(manifest.toString(), Charsets.UTF_8)
            if (!tmp.renameTo(target)) {
                tmp.delete()
                dir.deleteRecursively()
                false
            } else {
                true
            }
        } catch (error: Exception) {
            Log.w(TAG, "write manifest failed: ${error.javaClass.simpleName}")
            runCatching { dir.deleteRecursively() }
            false
        }
    }

    private data class CopiedFile(val kind: String, val displayName: String, val storedName: String, val mime: String)

    private fun copyUri(context: Context, uri: Uri, filesDir: File, alreadyBytes: Long, intentMime: String?): Pair<CopiedFile, Long>? {
        val resolver = context.contentResolver
        var displayName = queryDisplayName(context, uri)
        if (displayName.isEmpty()) {
            displayName = uri.lastPathSegment?.substringAfterLast('/') ?: "shared"
        }
        displayName = sanitizeDisplayName(displayName)
        val resolverMime = runCatching { resolver.getType(uri) }.getOrNull()
        val nameMime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(displayName.substringAfterLast('.', "").lowercase(Locale.ROOT))
        val mime = sequenceOf(resolverMime, nameMime, intentMime)
            .filterNotNull()
            .map { it.substringBefore(';').trim().lowercase(Locale.ROOT) }
            .firstOrNull { it.contains('/') && !it.contains('*') && it != "application/octet-stream" }
            ?: sequenceOf(resolverMime, intentMime).filterNotNull()
                .firstOrNull { it == "image/*" || it == "video/*" || it == "audio/*" }
            ?: "application/octet-stream"
        val ext = extensionFor(displayName, mime)
        val storedName = "${UUID.randomUUID().toString().replace("-", "")}.$ext"
        val dest = File(filesDir, storedName)
        var copiedBytes = 0L
        try {
            val input = resolver.openInputStream(uri) ?: return null
            input.use { source ->
                FileOutputStream(dest).use { output ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val count = source.read(buffer)
                        if (count < 0) break
                        copiedBytes += count
                        if (copiedBytes > MAX_SINGLE_BYTES || alreadyBytes + copiedBytes > MAX_TOTAL_BYTES) {
                            throw IOException("share file too large")
                        }
                        output.write(buffer, 0, count)
                    }
                    output.flush()
                }
            }
        } catch (error: Exception) {
            runCatching { dest.delete() }
            Log.w(TAG, "copy share uri failed: ${error.javaClass.simpleName}")
            return null
        }
        if (copiedBytes <= 0) {
            runCatching { dest.delete() }
            return null
        }
        val kind = when {
            mime.startsWith("image/") -> "image"
            mime.startsWith("video/") -> "video"
            mime.startsWith("audio/") -> "audio"
            else -> "file"
        }
        return Pair(CopiedFile(kind, displayName, storedName, mime), copiedBytes)
    }

    private fun queryDisplayName(context: Context, uri: Uri): String {
        return runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst()) return@use ""
                val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (index < 0) "" else cursor.getString(index) ?: ""
            } ?: ""
        }.getOrDefault("")
    }

    private fun sanitizeDisplayName(raw: String): String {
        val cleaned = raw.replace(Regex("[\\\\/:*?\"<>|\\r\\n\\t]"), "_").trim()
        val limited = if (cleaned.length > 120) cleaned.take(120) else cleaned
        return limited.ifEmpty { "shared" }
    }

    private fun extensionFor(displayName: String, mime: String): String {
        val dot = displayName.lastIndexOf('.')
        if (dot > 0 && dot < displayName.length - 1) {
            val ext = displayName.substring(dot + 1).lowercase(Locale.ROOT)
            if (Regex("^[a-z0-9]{1,8}$").matches(ext)) return ext
        }
        val fromMap = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
        if (!fromMap.isNullOrBlank()) return fromMap.lowercase(Locale.ROOT)
        return when (mime) {
            "image/jpeg" -> "jpg"
            "image/png" -> "png"
            "image/webp" -> "webp"
            "image/heic", "image/heif" -> "heic"
            "video/quicktime" -> "mov"
            "application/pdf" -> "pdf"
            "text/plain" -> "txt"
            else -> "bin"
        }
    }

    private fun isSafeRelativePath(relative: String): Boolean {
        if (relative.isEmpty() || relative.startsWith("/") || relative.contains("\\") || relative.contains("..")) {
            return false
        }
        return relative.startsWith("files/")
    }
}
