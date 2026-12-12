package com.nuwax.videostream

import android.os.Handler
import android.os.Looper
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

interface VideoListener {
    fun ready(root: String)
    fun request(id: String, head: String)
}
interface VideoWrite { fun done(ok: Boolean) }
interface VideoRead { fun done(status: Int, range: String, bytes: ByteBuffer) }

object VideoTransport {
    private val main = Handler(Looper.getMainLooper())
    private val workers = ThreadPoolExecutor(0, 20, 30, TimeUnit.SECONDS, SynchronousQueue<Runnable>())
    private val deadlines = Executors.newSingleThreadScheduledExecutor()
    private val servers = ConcurrentHashMap<String, ServerSocket>()
    private val clients = ConcurrentHashMap<String, Socket>()

    @JvmStatic fun start(listener: VideoListener) {
        Thread {
            var root = ""
            try {
                ServerSocket(0, 8, InetAddress.getByName("127.0.0.1")).use { server ->
                    root = "http://127.0.0.1:${server.localPort}/${UUID.randomUUID()}"
                    servers[root] = server
                    main.post { listener.ready(root) }
                    while (!server.isClosed) {
                        val socket = server.accept()
                        val id = "$root/${UUID.randomUUID()}"
                        clients[id] = socket
                        try {
                            if (clients.size > 12) { end(id); continue }
                            workers.execute {
                                try {
                                    socket.soTimeout = 10000
                                    val input = socket.getInputStream().buffered()
                                    val head = StringBuilder()
                                    while (head.length < 8192 && !head.endsWith("\r\n\r\n")) {
                                        val c = input.read()
                                        require(c in 1..127)
                                        head.append(c.toChar())
                                    }
                                    require(head.endsWith("\r\n\r\n"))
                                    main.post { if (clients.containsKey(id)) listener.request(id, head.toString()) }
                                } catch (_: Exception) { end(id) }
                            }
                        } catch (_: Exception) { end(id) }
                    }
                }
            } catch (_: Exception) {
                if (root.isEmpty()) main.post { listener.ready("") }
            } finally { if (root.isNotEmpty()) stop(root) }
        }.start()
    }

    @JvmStatic fun end(id: String) { try { clients.remove(id)?.close() } catch (_: Exception) {} }

    @JvmStatic fun stop(root: String) {
        try { servers.remove(root)?.close() } catch (_: Exception) {}
        clients.keys.filter { it.startsWith("$root/") }.forEach { end(it) }
    }

    @JvmStatic fun write(id: String, data: ByteBuffer, callback: VideoWrite) {
        try {
            workers.execute {
                val deadline = deadlines.schedule({ end(id) }, 30, TimeUnit.SECONDS)
                val ok = try {
                    val socket = clients[id] ?: throw IllegalStateException()
                    val content = data.duplicate()
                    content.rewind()
                    val bytes = ByteArray(content.remaining())
                    content.get(bytes)
                    socket.getOutputStream().write(bytes)
                    true
                } catch (_: Exception) { end(id); false }
                deadline.cancel(false)
                main.post { callback.done(ok) }
            }
        } catch (_: Exception) { end(id); callback.done(false) }
    }

    @JvmStatic fun read(url: String, range: String, limit: Int, callback: VideoRead) {
        try {
            workers.execute {
                var status = 0
                var contentRange = ""
                var data = ByteArray(0)
                var conn: HttpURLConnection? = null
                try {
                    require(limit in 1..524288)
                    conn = URL(url).openConnection() as HttpURLConnection
                    conn.connectTimeout = 10000
                    conn.readTimeout = 20000
                    conn.useCaches = false
                    conn.setRequestProperty("Range", range)
                    conn.setRequestProperty("Accept-Encoding", "identity")
                    status = conn.responseCode
                    if (status == 206) {
                        contentRange = conn.getHeaderField("Content-Range") ?: ""
                        conn.inputStream.use { input ->
                            val bytes = ByteArray(limit)
                            var n = 0
                            while (n < limit) {
                                val count = input.read(bytes, n, limit - n)
                                if (count < 0) break
                                n += count
                            }
                            if (input.read() == -1) data = if (n == limit) bytes else bytes.copyOf(n)
                        }
                    }
                } catch (_: Exception) { status = 0 } finally { conn?.disconnect() }
                main.post { callback.done(status, contentRange, ByteBuffer.wrap(data)) }
            }
        } catch (_: Exception) { callback.done(0, "", ByteBuffer.allocate(0)) }
    }
}
