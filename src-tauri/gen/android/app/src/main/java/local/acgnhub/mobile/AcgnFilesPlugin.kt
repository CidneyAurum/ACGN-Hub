package local.acgnhub.mobile

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.plugin.JSObject
import androidx.core.content.FileProvider
import androidx.annotation.Keep
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.util.concurrent.atomic.AtomicBoolean
import java.nio.file.Files
import java.util.Locale

@Keep
@InvokeArg
class SystemBarThemeArgs {
    var dark: Boolean = true
}

@Keep
@InvokeArg
class ShareFileArgs {
    lateinit var path: String
}

@Keep
@InvokeArg
class ComicDocumentArgs {
    lateinit var action: String
    var content: String? = null
}

/** All document URIs come from the system picker and never from the WebView. */
@Keep
@TauriPlugin
class AcgnFilesPlugin(private val activity: Activity) : Plugin(activity) {
    private val choosing = AtomicBoolean(false)

    @Command
    fun comicDocument(invoke: Invoke) {
        if (!choosing.compareAndSet(false, true)) {
            invoke.reject("请先完成上一次文件选择")
            return
        }
        try {
            val args = invoke.parseArgs(ComicDocumentArgs::class.java)
            val intent = when (args.action) {
                "importComic", "readBackup" -> Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    // Android file managers often classify CBZ and JSON as binary data.
                    type = "*/*"
                }
                "writeBackup", "writeNotes" -> Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    val backup = args.action == "writeBackup"
                    type = if (backup) "application/json" else "text/markdown"
                    putExtra(Intent.EXTRA_TITLE, if (backup) "ACGN-漫画记录.json" else "ACGN-漫画私人笔记.md")
                }
                else -> throw IllegalArgumentException("未知漫画文件操作")
            }
            intent.addCategory(Intent.CATEGORY_OPENABLE)
            startActivityForResult(invoke, intent, "comicDocumentResult")
        } catch (error: Exception) {
            choosing.set(false)
            invoke.reject("无法打开系统文件选择器")
        }
    }

    private fun copySelected(uri: Uri, output: OutputStream, limit: Long) {
        val input = activity.contentResolver.openInputStream(uri) ?: error("文件不可读")
        input.use {
            val bytes = ByteArray(65536)
            var total = 0L
            while (true) {
                val read = it.read(bytes)
                if (read < 0) break
                total += read
                require(total <= limit) { "所选文件超过大小限制" }
                output.write(bytes, 0, read)
            }
            require(total > 0) { "所选文件为空" }
        }
    }

    private fun comicInput(uri: Uri, result: JSObject) {
        val column = OpenableColumns.DISPLAY_NAME
        val name = activity.contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: "漫画.cbz"
        require(name.substringAfterLast('.').lowercase(Locale.ROOT) in setOf("zip", "cbz")) {
            "请选择 CBZ 或 ZIP 漫画"
        }
        val directory = File(activity.filesDir, "Files/Incoming")
        directory.mkdirs()
        val temp = File.createTempFile("comic-import-", ".part", directory)
        try {
            temp.outputStream().use { copySelected(uri, it, 512L * 1024 * 1024) }
            result.put("temporary", temp.name)
            result.put("name", name.take(255))
        } catch (error: Exception) {
            temp.delete()
            throw error
        }
    }

    @ActivityCallback
    fun comicDocumentResult(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode == Activity.RESULT_CANCELED) {
            choosing.set(false)
            val cancelled = JSObject()
            cancelled.put("cancelled", true)
            invoke.resolve(cancelled)
            return
        }
        if (result.resultCode != Activity.RESULT_OK || uri?.scheme != "content") {
            choosing.set(false)
            invoke.reject("没有取得可用的文件")
            return
        }
        Thread {
            try {
                val args = invoke.parseArgs(ComicDocumentArgs::class.java)
                val response = JSObject()
                when (args.action) {
                    "importComic" -> comicInput(uri, response)
                    "readBackup" -> {
                        val bytes = ByteArrayOutputStream()
                        copySelected(uri, bytes, 16L * 1024 * 1024)
                        response.put("content", bytes.toByteArray().decodeToString(throwOnInvalidSequence = true))
                    }
                    "writeBackup", "writeNotes" -> {
                        val data = args.content ?: error("缺少要保存的内容")
                        val output = activity.contentResolver.openOutputStream(uri, "wt") ?: error("文件不可写")
                        output.use { it.write(data.toByteArray(Charsets.UTF_8)) }
                    }
                    else -> error("未知漫画文件操作")
                }
                invoke.resolve(response)
            } catch (e: IllegalArgumentException) {
                invoke.reject(e.message ?: "文件类型或大小无效")
            } catch (e: Exception) {
                invoke.reject("读写失败，请检查文件格式、可用空间和文件访问权限")
            } finally {
                choosing.set(false)
            }
        }.start()
    }

    @Command
    fun setSystemBarTheme(invoke: Invoke) {
        val dark = invoke.parseArgs(SystemBarThemeArgs::class.java).dark
        activity.runOnUiThread {
            (activity as MainActivity).applySystemBarTheme(dark)
            invoke.resolve()
        }
    }

    @Command
    fun share(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ShareFileArgs::class.java)
            val root = File(activity.filesDir, "Files").canonicalFile
            val source = File(args.path).absoluteFile
            require(source.toPath().none { it.toString() == ".." }) { "导出文件路径无效" }
            val sourcePath = source.toPath().normalize()
            val rootPath = root.toPath()
            require(sourcePath.startsWith(rootPath) && sourcePath != rootPath) {
                "只能导出应用私有下载目录内的文件"
            }
            var checked = rootPath
            for (component in rootPath.relativize(sourcePath)) {
                val name = component.toString()
                require(!name.startsWith(".") && !name.endsWith(".") && !name.endsWith(" ") && name.none { it.isISOControl() }) {
                    "不能导出隐藏目录或下载控制文件"
                }
                checked = checked.resolve(component)
                require(!Files.isSymbolicLink(checked)) { "导出路径不能包含符号链接" }
            }
            require(source.isFile && source.length() > 0L && source.canonicalFile.toPath().startsWith(rootPath)) {
                "请选择已完成的普通文件"
            }
            val extension = source.extension.lowercase(Locale.ROOT)
            require(extension !in setOf("part", "tmp", "aria2", "download")) { "下载尚未完成，不能导出临时文件" }
            val mime = when (extension) {
                "cbz" -> "application/vnd.comicbook+zip"
                "txt" -> "text/plain"
                else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
            }
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", source)
            val send = Intent(Intent.ACTION_SEND).apply {
                type = mime
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri(source.name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.runOnUiThread {
                try {
                    activity.startActivity(Intent.createChooser(send, "导出或分享文件"))
                    invoke.resolve()
                } catch (error: Exception) {
                    invoke.reject(error.message ?: "无法打开系统导出选择器")
                }
            }
        } catch (error: Exception) {
            invoke.reject(error.message ?: "导出文件校验失败")
        }
    }
}
