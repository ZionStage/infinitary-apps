package com.getinfinitary.app.journeys

import android.graphics.Rect
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProbeA11yJourney : TalkJourney() {
    private val args = InstrumentationRegistry.getArguments()

    @Test fun probe() {
        instrumentation.runOnMainSync { android.webkit.WebView.setWebContentsDebuggingEnabled(true) }
        launchJoined()
        Log.i(TAG, "a11y ${services()}")
        Log.i(TAG, "chromium ${chromiumState()}")
        val rounds = args.getString("rounds")?.toIntOrNull() ?: 10
        val commands = (args.getString("cards") ?: "plan-careful-card,batch-setup-card").split(",")
        var misses = 0
        val healed = mutableListOf<String>()
        repeat(rounds) { round ->
            for (command in commands) {
                val card = home(command)
                val want = when (command) {
                    "plan-careful-card" -> strings(card.getJSONArray("approaches"))[0]
                    "batch-setup-card" -> "alpha-service"
                    else -> card.optString("want", card.getString("title"))
                }
                showCard(card.getString("title"))
                val started = SystemClock.uptimeMillis()
                val found = soon(20_000) { has(want) }
                val took = SystemClock.uptimeMillis() - started
                Log.i(TAG, "round=$round card=$command found=$found took=${took}ms generation=${com.getinfinitary.app.WebRenderer.generation} ${web()}")
                if (!found) {
                    misses += 1
                    picture("miss-$round-$command")
                    webTree()
                    Log.i(TAG, "MISS-WAIT round=$round card=$command")
                    SystemClock.sleep((args.getString("missWait")?.toLongOrNull() ?: 5_000L))
                    Log.i(TAG, "after wait found=${has(want)} page=${js(PAGE_STATE)} ${web()}")
                    // Each nudge is tried only while the words are still missing, cheapest first.
                    val nudges = listOf(
                        "invalidate" to { instrumentation.runOnMainSync { shownWeb()?.invalidate() } },
                        "host-style" to { Log.i(TAG, "host-style js=${js(HOST_STYLE)}") },
                        "frame-width" to { Log.i(TAG, "frame-width js=${js(FRAME_WIDTH)}") },
                    )
                    var healedBy: String? = null
                    for ((name, nudge) in nudges) {
                        nudge()
                        val now = soon(4_000) { has(want) }
                        Log.i(TAG, "round=$round card=$command nudge=$name found=$now page=${js(PAGE_STATE)} ${web()}")
                        if (now) { healedBy = name; break }
                    }
                    Log.i(TAG, "round=$round card=$command healedBy=$healedBy")
                    healed += "$round/$command:$healedBy"
                    if (healedBy != null) webTree()
                }
            }
        }
        Log.i(TAG, "misses=$misses of ${rounds * commands.size}")
        // The check keeps a journey's logcat only when it fails, so the probe always fails with its tally.
        throw AssertionError("A11YPROBE misses=$misses of ${rounds * commands.size}; healed=$healed")
    }

    /** Diagnostic only: the plain fields of Chromium's accessibility objects behind the first WebView's provider. */
    private fun chromiumState(): String {
        val said = StringBuilder()
        instrumentation.runOnMainSync {
            val activity = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
                .getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED).firstOrNull() ?: return@runOnMainSync
            fun views(v: android.view.View, out: MutableList<android.webkit.WebView>) {
                if (v is android.webkit.WebView) out += v
                if (v is android.view.ViewGroup) for (i in 0 until v.childCount) views(v.getChildAt(i), out)
            }
            val webs = mutableListOf<android.webkit.WebView>()
            views(activity.window.decorView, webs)
            said.append("webviews=${webs.size} ")
            val web = webs.firstOrNull() ?: return@runOnMainSync
            val seen = java.util.IdentityHashMap<Any, Boolean>()
            fun search(o: Any?, depth: Int) {
                if (o == null || depth > 3 || seen.put(o, true) != null) return
                var c: Class<*>? = o.javaClass
                val name = o.javaClass.name
                while (c != null && c != Any::class.java) {
                    for (f in c.declaredFields) {
                        if (java.lang.reflect.Modifier.isStatic(f.modifiers)) continue
                        runCatching {
                            f.isAccessible = true
                            val v = f.get(o)
                            when {
                                f.type.isPrimitive || v is String -> if (name.contains("ccessib")) said.append("${name.substringAfterLast('.')}.${f.name}=$v ")
                                v is Collection<*> -> if (name.contains("ccessib")) said.append("${name.substringAfterLast('.')}.${f.name}=${v.take(20)} ")
                                v is android.util.SparseArray<*> -> said.append("${name.substringAfterLast('.')}.${f.name}=sparse${v.size()} ")
                                v != null && !v.javaClass.name.startsWith("java.") && !v.javaClass.name.startsWith("android.") -> search(v, depth + 1)
                            }
                        }
                    }
                    c = c.superclass
                }
            }
            search(web.accessibilityNodeProvider, 0)
        }
        return said.toString()
    }

    private fun services(): String {
        val manager = instrumentation.targetContext.getSystemService(android.view.accessibility.AccessibilityManager::class.java)
        val list = manager.getEnabledAccessibilityServiceList(android.accessibilityservice.AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
        return "enabled=${manager.isEnabled} services=${list.map { it.id + ":" + Integer.toHexString(it.eventTypes) }}"
    }

    private fun has(want: String) = pageParts().any { it.words == want || it.words.startsWith("$want ") }

    private fun webView(): AccessibilityNodeInfo? {
        var found: AccessibilityNodeInfo? = null
        eachNode { node -> if (node.className == "android.webkit.WebView" && node.packageName == PACKAGE) { found = node; false } else true }
        return found
    }

    private fun web(): String {
        val view = webView() ?: return "web=none"
        var count = 0
        var depth = 0
        var words = 0
        fun walk(node: AccessibilityNodeInfo?, at: Int) {
            if (node == null || at > 80) return
            count += 1; depth = maxOf(depth, at)
            if (!node.text.isNullOrBlank() || !node.contentDescription.isNullOrBlank()) words += 1
            for (index in 0 until node.childCount) walk(node.getChild(index), at + 1)
        }
        walk(view, 0)
        val box = Rect().also(view::getBoundsInScreen)
        return "web nodes=$count depth=$depth worded=$words kids=${view.childCount} box=$box shown=${view.isVisibleToUser}"
    }

    private fun webTree() {
        val view = webView() ?: return
        fun walk(node: AccessibilityNodeInfo?, at: Int) {
            if (node == null || at > 80) return
            val box = Rect().also(node::getBoundsInScreen)
            val words = (node.text ?: node.contentDescription)?.toString()?.take(50)?.replace('\n', ' ')
            Log.i(TAG, "${" ".repeat(at)}${node.className?.toString()?.substringAfterLast('.')} kids=${node.childCount} shown=${node.isVisibleToUser} $box \"$words\" ${node.viewIdResourceName ?: ""}")
            for (index in 0 until node.childCount) walk(node.getChild(index), at + 1)
        }
        walk(view, 0)
    }

    /** Diagnostic only: the WebView on screen. Main thread only. */
    private fun shownWeb(): android.webkit.WebView? {
        val activity = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
            .getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED).firstOrNull() ?: return null
        fun views(v: android.view.View, out: MutableList<android.webkit.WebView>) {
            if (v is android.webkit.WebView) out += v
            if (v is android.view.ViewGroup) for (i in 0 until v.childCount) views(v.getChildAt(i), out)
        }
        val webs = mutableListOf<android.webkit.WebView>()
        views(activity.window.decorView, webs)
        return webs.firstOrNull { it.isShown }
    }

    /** Diagnostic only: runs `script` in the shown card body's host page and returns its JSON answer. */
    private fun js(script: String): String? {
        val latch = java.util.concurrent.CountDownLatch(1)
        var out: String? = null
        instrumentation.runOnMainSync {
            val web = shownWeb()
            if (web == null) { out = "no-webview"; latch.countDown() } else web.evaluateJavascript(script) { out = it; latch.countDown() }
        }
        latch.await(5, java.util.concurrent.TimeUnit.SECONDS)
        return out
    }

    private companion object {
        const val TAG = "A11YPROBE"
        const val PAGE_STATE = "JSON.stringify({ready: document.readyState, hidden: document.hidden, " +
            "frames: document.querySelectorAll('iframe').length, " +
            "frame: (() => { const f = document.querySelector('iframe'); return f ? f.style.height + ' ' + f.getBoundingClientRect().height : null })(), " +
            "inner: innerWidth + 'x' + innerHeight})"
        const val HOST_STYLE = "(() => { document.body.style.outline = document.body.style.outline ? '' : '1px solid transparent'; return document.body.style.outline })()"
        const val FRAME_WIDTH = "(() => { const f = document.querySelector('iframe'); if (!f) return 'none'; " +
            "f.style.width = 'calc(100% - 1px)'; setTimeout(() => { f.style.width = '' }, 400); return 'narrowed' })()"
    }
}
