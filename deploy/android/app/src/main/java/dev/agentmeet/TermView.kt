package dev.agentmeet

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Typeface
import android.text.InputType
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import com.termux.terminal.KeyHandler
import com.termux.terminal.TerminalEmulator
import com.termux.terminal.TerminalOutput
import com.termux.terminal.TerminalSession
import com.termux.terminal.TerminalSessionClient
import com.termux.view.TerminalRenderer
import kotlin.math.max
import kotlin.math.min

/** Pure key helpers (unit-tested). */
object Keys {
    /** Ctrl+<char> as the control byte a terminal expects, or null when there is none. */
    fun ctrl(c: Char): Char? = when (c) {
        in 'a'..'z' -> (c.code - 'a'.code + 1).toChar()
        in 'A'..'Z' -> (c.code - 'A'.code + 1).toChar()
        ' ', '@', '2' -> 0.toChar()
        '[', '3' -> 27.toChar()
        '\\', '4' -> 28.toChar()
        ']', '5' -> 29.toChar()
        '^', '6' -> 30.toChar()
        '_', '-', '7' -> 31.toChar()
        else -> null
    }
}

/**
 * A terminal View for a REMOTE pane: Termux's TerminalEmulator parses the bytes Codeman
 * streams over the WebSocket and TerminalRenderer draws them. Termux's own TerminalView
 * can't be used: it only accepts a TerminalSession, which is final and spawns a LOCAL
 * process. Keystrokes go out through [send]; nothing the emulator writes back (answers to
 * terminal queries) is forwarded, because the real tmux pane already answers those.
 */
class TermView(context: Context) : View(context) {
    var send: (String) -> Unit = {}
    var onResize: (cols: Int, rows: Int) -> Unit = { _, _ -> }

    /** One-shot Ctrl from the key row: applies to the next typed character. */
    var ctrlArmed = false
        set(value) { field = value; onCtrlChange(value) }
    var onCtrlChange: (Boolean) -> Unit = {}

    private val renderer = TerminalRenderer((14 * resources.displayMetrics.scaledDensity).toInt(), Typeface.MONOSPACE)
    private var emulator: TerminalEmulator? = null
    private var topRow = 0 // 0 = live screen, negative = scrolled into history
    private var scrollAccum = 0f

    private val output = object : TerminalOutput() {
        override fun write(data: ByteArray, offset: Int, count: Int) {} // query replies: dropped on purpose
        override fun titleChanged(oldTitle: String?, newTitle: String?) {}
        override fun onCopyTextToClipboard(text: String?) {}
        override fun onPasteTextFromClipboard() {}
        override fun onBell() {}
        override fun onColorsChanged() {}
    }

    private val client = object : TerminalSessionClient {
        override fun onTextChanged(changedSession: TerminalSession) {}
        override fun onTitleChanged(changedSession: TerminalSession) {}
        override fun onSessionFinished(finishedSession: TerminalSession) {}
        override fun onCopyTextToClipboard(session: TerminalSession, text: String?) {}
        override fun onPasteTextFromClipboard(session: TerminalSession?) {}
        override fun onBell(session: TerminalSession) {}
        override fun onColorsChanged(session: TerminalSession) {}
        override fun onTerminalCursorStateChange(state: Boolean) {}
        override fun getTerminalCursorStyle(): Int = 0
        override fun logError(tag: String?, message: String?) {}
        override fun logWarn(tag: String?, message: String?) {}
        override fun logInfo(tag: String?, message: String?) {}
        override fun logDebug(tag: String?, message: String?) {}
        override fun logVerbose(tag: String?, message: String?) {}
        override fun logStackTraceWithMessage(tag: String?, message: String?, e: Exception?) {}
        override fun logStackTrace(tag: String?, e: Exception?) {}
    }

    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent) = true

        override fun onSingleTapUp(e: MotionEvent): Boolean {
            performClick()
            return true
        }

        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, dx: Float, dy: Float): Boolean {
            val emu = emulator ?: return true
            scrollAccum += dy
            val lines = (scrollAccum / renderer.fontLineSpacing).toInt()
            if (lines != 0) {
                scrollAccum -= lines * renderer.fontLineSpacing
                topRow = min(0, max(-emu.screen.activeTranscriptRows, topRow + lines))
                invalidate()
            }
            return true
        }
    })

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        setBackgroundColor(Color.BLACK)
    }

    val cols: Int get() = emulator?.mColumns ?: 0
    val rows: Int get() = emulator?.mRows ?: 0

    /** Feed raw terminal output (main thread only). */
    fun feed(data: String) {
        val emu = emulator ?: return
        val bytes = data.toByteArray()
        emu.append(bytes, bytes.size)
        topRow = 0
        invalidate()
    }

    fun reset() {
        emulator?.reset()
        topRow = 0
        invalidate()
    }

    /** Adopt the geometry the server's pane really holds (another client may have won it). */
    fun adoptSize(c: Int, r: Int) {
        val emu = emulator ?: return
        if (c > 0 && r > 0 && (c != emu.mColumns || r != emu.mRows)) {
            emu.resize(c, r, renderer.fontWidth.toInt(), renderer.fontLineSpacing)
            invalidate()
        }
    }

    fun showKeyboard() {
        requestFocus()
        context.getSystemService(InputMethodManager::class.java).showSoftInput(this, InputMethodManager.SHOW_IMPLICIT)
    }

    /** Send an Android key (arrows, Esc, Tab, …) using the emulator's current key modes. */
    fun sendKey(keyCode: Int) {
        val emu = emulator
        val code = KeyHandler.getCode(keyCode, 0, emu?.isCursorKeysApplicationMode ?: false, false)
        if (code != null) send(code)
    }

    private fun sendText(text: CharSequence) {
        if (text.isEmpty()) return
        var s = text.toString().replace('\n', '\r')
        if (ctrlArmed) {
            Keys.ctrl(s[0])?.let { s = it + s.substring(1) }
            ctrlArmed = false
        }
        send(s)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        val c = max(4, (w / renderer.fontWidth).toInt())
        val r = max(4, h / renderer.fontLineSpacing)
        val emu = emulator
        if (emu == null) {
            emulator = TerminalEmulator(output, c, r, renderer.fontWidth.toInt(), renderer.fontLineSpacing, 5000, client)
        } else {
            emu.resize(c, r, renderer.fontWidth.toInt(), renderer.fontLineSpacing)
        }
        onResize(c, r)
    }

    override fun onDraw(canvas: Canvas) {
        val emu = emulator ?: return
        renderer.render(emu, canvas, topRow, -1, -1, -1, -1)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean = gestures.onTouchEvent(event)

    override fun performClick(): Boolean {
        super.performClick()
        showKeyboard()
        return true
    }

    override fun onCheckIsTextEditor() = true

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
        // Visible-password + no suggestions: keyboards then commit plain characters, no autocorrect.
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or
            InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI
        return object : BaseInputConnection(this, true) {
            override fun commitText(text: CharSequence, newCursorPosition: Int): Boolean {
                super.commitText(text, newCursorPosition)
                flush()
                return true
            }

            override fun finishComposingText(): Boolean {
                super.finishComposingText()
                flush()
                return true
            }

            override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
                // An empty editor still gets a delete for backspace: send DEL per character.
                repeat(max(1, beforeLength)) { send("\u007f") }
                return true
            }

            private fun flush() {
                val e = editable ?: return
                sendText(e)
                e.clear()
            }
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> send("\r")
            KeyEvent.KEYCODE_DEL -> send("\u007f")
            KeyEvent.KEYCODE_BACK -> return super.onKeyDown(keyCode, event)
            else -> {
                val emu = emulator
                var mod = 0
                if (event.isCtrlPressed) mod = mod or KeyHandler.KEYMOD_CTRL
                if (event.isAltPressed) mod = mod or KeyHandler.KEYMOD_ALT
                if (event.isShiftPressed) mod = mod or KeyHandler.KEYMOD_SHIFT
                val code = KeyHandler.getCode(keyCode, mod, emu?.isCursorKeysApplicationMode ?: false, false)
                if (code != null) {
                    send(code)
                } else {
                    val uc = event.getUnicodeChar(event.metaState and KeyEvent.META_CTRL_MASK.inv())
                    if (uc == 0) return super.onKeyDown(keyCode, event)
                    val ch = uc.toChar()
                    if (event.isCtrlPressed) Keys.ctrl(ch)?.let { send(it.toString()) } else sendText(ch.toString())
                }
            }
        }
        return true
    }
}
