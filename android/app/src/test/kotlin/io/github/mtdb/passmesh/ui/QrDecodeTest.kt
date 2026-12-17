package io.github.mtdb.passmesh.ui

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Test

/** Camera frames as the analyzer sees them: any orientation, inverted, and with padded rows. */
class QrDecodeTest {
    private val text = "passmesh-join:synthetic-code-for-tests"
    private val size = 240
    private val code = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)

    private fun frame(rotated: Boolean, inverted: Boolean, padding: Int): ByteArray {
        val rowStride = size + padding
        val bytes = ByteArray(rowStride * size) { 0x7f }
        for (y in 0 until size) {
            for (x in 0 until size) {
                val dark = if (rotated) code[y, size - 1 - x] else code[x, y]
                bytes[y * rowStride + x] = if (dark != inverted) 0 else 0xff.toByte()
            }
        }
        return bytes
    }

    private fun decode(rotated: Boolean = false, inverted: Boolean = false, padding: Int = 0) =
        decodeLuminance(
            createReader(),
            frame(rotated, inverted, padding),
            size + padding,
            size,
            size,
        )

    @Test
    fun decodesUprightRotatedInvertedAndPaddedFrames() {
        assertEquals(text, decode())
        assertEquals(text, decode(rotated = true))
        assertEquals(text, decode(inverted = true))
        assertEquals(text, decode(rotated = true, inverted = true, padding = 16))
    }

    @Test
    fun aFrameWithoutACodeGivesNothing() {
        assertEquals(
            null,
            decodeLuminance(createReader(), ByteArray(size * size), size, size, size),
        )
    }
}
