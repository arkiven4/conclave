package dev.agentmeet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KeysTest {
    @Test
    fun ctrlLettersMapToControlBytes() {
        assertEquals('\u0003', Keys.ctrl('c'))
        assertEquals('\u0003', Keys.ctrl('C'))
        assertEquals('\u0001', Keys.ctrl('a'))
        assertEquals('\u001a', Keys.ctrl('z'))
    }

    @Test
    fun ctrlSymbols() {
        assertEquals('\u001b', Keys.ctrl('['))
        assertEquals('\u0000', Keys.ctrl(' '))
        assertEquals('\u001f', Keys.ctrl('_'))
    }

    @Test
    fun ctrlOfOtherCharsIsNull() {
        assertNull(Keys.ctrl('é'))
        assertNull(Keys.ctrl('1'))
    }
}
