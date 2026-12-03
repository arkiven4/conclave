package dev.conclave

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MeetingLogicTest {
    @Test
    fun galleryFitUsesLargestTileAcrossPossibleColumnCounts() {
        assertEquals(0, galleryFit(0, 800.0, 600.0, 16.0, 4.0 / 3))
        assertEquals(400, galleryFit(1, 800.0, 300.0, 16.0, 4.0 / 3))
        assertEquals(389, galleryFit(4, 800.0, 600.0, 16.0, 4.0 / 3))
        assertEquals(192, galleryFit(6, 400.0, 780.0, 16.0, 4.0 / 3))
        assertEquals(16, galleryFit(2, 50.0, 12.5, 16.0, 4.0 / 3))
        assertEquals(0, galleryFit(2, 0.0, 10.0, 16.0, 4.0 / 3))
    }

    @Test
    fun cameraFrameReadsUnsignedRevisionAndJpegOffset() {
        val packet = byteArrayOf(4) + "mira".encodeToByteArray() +
            byteArrayOf(0x81.toByte(), 0x23, 0x45, 0x67) + jpeg
        assertEquals(CameraFrame("mira", 0x81234567L, 9), parseCameraFrame(packet))
        assertEquals(CameraFrame("mira", 0L, 9), parseCameraFrame(frame("mira", jpeg)))
    }

    @Test
    fun cameraFrameRejectsTruncatedInvalidAndOversizePackets() {
        assertNull(parseCameraFrame(byteArrayOf()))
        assertNull(parseCameraFrame(byteArrayOf(0) + ByteArray(4) + jpeg))
        assertNull(parseCameraFrame(byteArrayOf(255.toByte(), 1) + jpeg))
        assertNull(parseCameraFrame(frame("Mi ra", jpeg)))
        assertNull(parseCameraFrame(frame("mira", jpeg.copyOf(3))))
        assertNull(parseCameraFrame(frame("mira", ByteArray(4))))
        assertNull(parseCameraFrame(frame("mira", jpeg.take(2).toByteArray() + ByteArray(32765) + jpeg.takeLast(2).toByteArray())))
    }

    private fun frame(id: String, payload: ByteArray) = byteArrayOf(id.length.toByte()) + id.encodeToByteArray() + ByteArray(4) + payload
    private val jpeg = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0xd9.toByte())
}
