package com.getinfinitary.app.journeys

import android.net.LocalSocket
import android.net.LocalSocketAddress
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream

/** Diagnostic only: a DevTools connection to this process's WebView pages over Chromium's own socket. */
class ProbeDevTools private constructor(private val socket: LocalSocket) : AutoCloseable {
    private val input: InputStream = socket.inputStream
    private val output: OutputStream = socket.outputStream
    private var next = 1

    fun call(method: String, params: JSONObject = JSONObject()): JSONObject {
        val id = next++
        send(JSONObject().put("id", id).put("method", method).put("params", params).toString())
        while (true) {
            val message = JSONObject(receive())
            if (message.optInt("id", -1) == id) return message
        }
    }

    private fun send(text: String) {
        val payload = text.toByteArray()
        val frame = ByteArrayOutputStream()
        frame.write(0x81)
        when {
            payload.size < 126 -> frame.write(0x80 or payload.size)
            payload.size < 65536 -> { frame.write(0x80 or 126); frame.write(payload.size shr 8); frame.write(payload.size and 0xff) }
            else -> { frame.write(0x80 or 127); for (shift in 56 downTo 0 step 8) frame.write(((payload.size.toLong() shr shift) and 0xff).toInt()) }
        }
        frame.write(byteArrayOf(0, 0, 0, 0))
        frame.write(payload)
        output.write(frame.toByteArray())
        output.flush()
    }

    private fun receive(): String {
        val message = ByteArrayOutputStream()
        while (true) {
            val head = read(2)
            val fin = (head[0].toInt() and 0x80) != 0
            var length = (head[1].toInt() and 0x7f).toLong()
            if (length == 126L) { val b = read(2); length = ((b[0].toInt() and 0xff) shl 8 or (b[1].toInt() and 0xff)).toLong() }
            else if (length == 127L) { val b = read(8); length = b.fold(0L) { acc, byte -> (acc shl 8) or (byte.toLong() and 0xff) } }
            message.write(read(length.toInt()))
            if (fin) return message.toString("UTF-8")
        }
    }

    private fun read(count: Int): ByteArray {
        val bytes = ByteArray(count)
        var at = 0
        while (at < count) {
            val got = input.read(bytes, at, count - at)
            if (got < 0) error("DevTools closed")
            at += got
        }
        return bytes
    }

    override fun close() = socket.close()

    companion object {
        private fun connect(): LocalSocket = LocalSocket().apply {
            connect(LocalSocketAddress("webview_devtools_remote_${android.os.Process.myPid()}", LocalSocketAddress.Namespace.ABSTRACT))
            soTimeout = 15_000
        }

        private fun headers(input: InputStream): String {
            val seen = StringBuilder()
            while (!seen.endsWith("\r\n\r\n")) {
                val byte = input.read()
                if (byte < 0) break
                seen.append(byte.toChar())
            }
            return seen.toString()
        }

        /** The DevTools page list: each page's url, description and socket path. */
        fun pages(): JSONArray = connect().use { socket ->
            socket.outputStream.write("GET /json/list HTTP/1.1\r\nHost: localhost\r\n\r\n".toByteArray())
            val head = headers(socket.inputStream)
            val length = Regex("(?i)content-length: *(\\d+)").find(head)?.groupValues?.get(1)?.toInt()
            val body = ByteArrayOutputStream()
            val chunk = ByteArray(8192)
            // Without a length the server ends the answer by closing the socket.
            while (length == null || body.size() < length) {
                val got = runCatching { socket.inputStream.read(chunk) }.getOrDefault(-1)
                if (got < 0) break
                body.write(chunk, 0, got)
            }
            val text = body.toString("UTF-8")
            runCatching { JSONArray(text) }.getOrElse { error("DevTools answered ${head.take(200)} ${text.take(300)}") }
        }

        fun open(path: String): ProbeDevTools {
            val socket = connect()
            socket.outputStream.write(
                ("GET $path HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").toByteArray()
            )
            val head = headers(socket.inputStream)
            check(head.startsWith("HTTP/1.1 101")) { "DevTools refused the upgrade: ${head.take(120)}" }
            return ProbeDevTools(socket)
        }
    }
}
