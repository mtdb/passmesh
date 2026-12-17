package io.github.mtdb.passmesh.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import io.github.mtdb.passmesh.R
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Back calls [onDismiss], so the system back button closes the scanner before leaving its screen.
 */
@Composable
fun QrScanner(onCode: (String) -> Unit, onDismiss: () -> Unit) {
    BackHandler(onBack = onDismiss)
    val context = LocalContext.current
    var granted by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    val permissionRequest =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            granted = it
        }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (granted) {
            CameraPreview(onCode)
        } else {
            Text(stringResource(R.string.camera_permission_needed))
            Button(onClick = { permissionRequest.launch(Manifest.permission.CAMERA) }) {
                Text(stringResource(R.string.camera_permission))
            }
        }
    }
}

@Composable
private fun CameraPreview(onCode: (String) -> Unit) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var provider by remember { mutableStateOf<ProcessCameraProvider?>(null) }
    val cameraExecutor = remember { Executors.newSingleThreadExecutor() }
    val delivered = remember { AtomicBoolean(false) }
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val activeProvider = rememberUpdatedState(provider)
    val currentOnCode = rememberUpdatedState(onCode)
    DisposableEffect(Unit) {
        onDispose {
            activeProvider.value?.unbindAll()
            cameraExecutor.shutdown()
        }
    }
    AndroidView(
        factory = { viewContext ->
            createPreview(
                viewContext,
                lifecycleOwner,
                cameraExecutor,
                delivered,
                mainHandler,
                { currentOnCode.value(it) },
                onProvider = { provider = it },
            )
        },
        modifier = Modifier.fillMaxWidth().height(320.dp),
    )
}

private fun createPreview(
    context: android.content.Context,
    lifecycleOwner: androidx.lifecycle.LifecycleOwner,
    cameraExecutor: java.util.concurrent.ExecutorService,
    delivered: AtomicBoolean,
    mainHandler: Handler,
    onCode: (String) -> Unit,
    onProvider: (ProcessCameraProvider) -> Unit,
): PreviewView {
    val previewView = PreviewView(context)
    val providerFuture = ProcessCameraProvider.getInstance(context)
    providerFuture.addListener(
        {
            val provider = providerFuture.get()
            onProvider(provider)
            val preview =
                Preview.Builder().build().also { it.surfaceProvider = previewView.surfaceProvider }
            val analysis = createAnalysis(cameraExecutor, delivered, mainHandler, onCode)
            bindCamera(provider, lifecycleOwner, preview, analysis)
        },
        ContextCompat.getMainExecutor(context),
    )
    return previewView
}

private fun createAnalysis(
    cameraExecutor: java.util.concurrent.ExecutorService,
    delivered: AtomicBoolean,
    mainHandler: Handler,
    onCode: (String) -> Unit,
): ImageAnalysis {
    val analysis =
        ImageAnalysis.Builder()
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
    val reader = createReader()
    val frame = FrameBuffer()
    analysis.setAnalyzer(cameraExecutor) { image ->
        try {
            if (!delivered.get()) {
                decode(image, reader, frame)?.let { text ->
                    if (delivered.compareAndSet(false, true)) mainHandler.post { onCode(text) }
                }
            }
        } finally {
            image.close()
        }
    }
    return analysis
}

internal fun createReader(): MultiFormatReader =
    MultiFormatReader().apply {
        setHints(
            mapOf(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.TRY_HARDER to true,
                DecodeHintType.ALSO_INVERTED to true,
            )
        )
    }

private fun bindCamera(
    provider: ProcessCameraProvider,
    lifecycleOwner: androidx.lifecycle.LifecycleOwner,
    preview: Preview,
    analysis: ImageAnalysis,
) {
    try {
        provider.unbindAll()
        provider.bindToLifecycle(
            lifecycleOwner,
            CameraSelector.DEFAULT_BACK_CAMERA,
            preview,
            analysis,
        )
    } catch (_: Exception) {
        analysis.clearAnalyzer()
    }
}

/** The luminance of one frame, reused for every frame on the analysis thread. */
private class FrameBuffer {
    var bytes = ByteArray(0)
}

private fun decode(image: ImageProxy, reader: MultiFormatReader, frame: FrameBuffer): String? {
    // The Y plane of YUV_420_888 has a pixel stride of 1; rows may be padded to rowStride.
    val plane = image.planes.firstOrNull() ?: return null
    val buffer = plane.buffer.duplicate().apply { rewind() }
    val size = buffer.remaining()
    if (frame.bytes.size < plane.rowStride * image.height) {
        frame.bytes = ByteArray(plane.rowStride * image.height)
    }
    buffer.get(frame.bytes, 0, size)
    return try {
        decodeLuminance(reader, frame.bytes, plane.rowStride, image.width, image.height)
    } finally {
        frame.bytes.fill(0, 0, size)
    }
}

/**
 * Decodes a QR code from a luminance plane whose rows are [rowStride] bytes apart, as it is laid
 * out in memory. QR codes are found in any orientation, and the ALSO_INVERTED hint already retries
 * light-on-dark codes.
 */
internal fun decodeLuminance(
    reader: MultiFormatReader,
    luminance: ByteArray,
    rowStride: Int,
    width: Int,
    height: Int,
): String? {
    val source = PlanarYUVLuminanceSource(luminance, rowStride, height, 0, 0, width, height, false)
    return try {
        reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
    } catch (_: Exception) {
        null
    } finally {
        reader.reset()
    }
}
