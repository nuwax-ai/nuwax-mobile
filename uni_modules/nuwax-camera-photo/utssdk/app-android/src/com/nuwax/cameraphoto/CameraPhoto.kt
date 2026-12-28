package com.nuwax.cameraphoto

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import java.io.File

object CameraPhoto {
    private const val MAX_EDGE = 2560

    @JvmStatic
    fun normalize(context: Context, path: String): String {
        val uri = Uri.parse(path)
        val fileUri = if (uri.scheme == null) Uri.fromFile(File(path)) else uri
        val resolver = context.contentResolver
        var destination: File? = null
        try {
            val exif = when {
                fileUri.scheme == "file" -> ExifInterface(fileUri.path ?: return path)
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.N -> resolver.openInputStream(fileUri)?.use { ExifInterface(it) }
                else -> null
            }
            val orientation = exif?.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
                ?: ExifInterface.ORIENTATION_NORMAL
            val matrix = Matrix().apply {
                when (orientation) {
                    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> setScale(-1f, 1f)
                    ExifInterface.ORIENTATION_ROTATE_180 -> setRotate(180f)
                    ExifInterface.ORIENTATION_FLIP_VERTICAL -> setScale(1f, -1f)
                    ExifInterface.ORIENTATION_TRANSPOSE -> { setRotate(90f); postScale(-1f, 1f) }
                    ExifInterface.ORIENTATION_ROTATE_90 -> setRotate(90f)
                    ExifInterface.ORIENTATION_TRANSVERSE -> { setRotate(270f); postScale(-1f, 1f) }
                    ExifInterface.ORIENTATION_ROTATE_270 -> setRotate(270f)
                    else -> Unit
                }
            }
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            resolver.openInputStream(fileUri)?.use { BitmapFactory.decodeStream(it, null, options) }
            val edge = maxOf(options.outWidth, options.outHeight)
            if (edge <= 0 || (matrix.isIdentity && edge <= MAX_EDGE)) return path
            options.inJustDecodeBounds = false
            options.inSampleSize = 1
            while (edge / options.inSampleSize > 2 * MAX_EDGE) options.inSampleSize *= 2
            val bitmap = resolver.openInputStream(fileUri)?.use { BitmapFactory.decodeStream(it, null, options) } ?: return path
            try {
                val scale = MAX_EDGE.toFloat() / maxOf(bitmap.width, bitmap.height)
                if (scale < 1f) matrix.postScale(scale, scale)
                val corrected = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
                try {
                    val output = File.createTempFile("nuwax-camera-", ".jpg", context.cacheDir)
                    destination = output
                    if (output.outputStream().use { corrected.compress(Bitmap.CompressFormat.JPEG, 90, it) }) {
                        destination = null
                        return output.absolutePath
                    }
                } finally {
                    if (corrected !== bitmap) corrected.recycle()
                }
            } finally {
                bitmap.recycle()
            }
        } catch (_: Exception) {
            return path
        } finally {
            destination?.delete()
        }
        return path
    }
}
