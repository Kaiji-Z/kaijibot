package com.kaiji.launcher

import android.app.Activity
import android.content.Intent
import android.util.Log
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream

/** Extracts a bundled APK (res/raw, stored uncompressed) and hands it to the system installer. */
object BundledApkInstaller {
    fun install(activity: Activity, rawResId: Int, fileName: String, packageName: String) {
        LauncherLog.action("INSTALL_PROMPT", "package=$packageName")
        Thread {
            val apk = File(activity.cacheDir, fileName)
            try {
                activity.resources.openRawResource(rawResId).use { input ->
                    FileOutputStream(apk).use { output -> input.copyTo(output) }
                }
            } catch (e: Exception) {
                Log.e(LauncherLog.TAG, "cannot extract $fileName", e)
                activity.runOnUiThread {
                    if (!activity.isFinishing && !activity.isDestroyed) {
                        android.widget.Toast.makeText(activity, "无法准备安装包: ${e.message}", android.widget.Toast.LENGTH_LONG).show()
                    }
                }
                return@Thread
            }
            activity.runOnUiThread {
                if (activity.isFinishing || activity.isDestroyed) {
                    return@runOnUiThread
                }
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
                val intent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                try {
                    activity.startActivity(intent)
                } catch (e: Exception) {
                    Log.e(LauncherLog.TAG, "cannot start the installer for $packageName", e)
                    android.widget.Toast.makeText(activity, "无法启动安装器: ${e.message}", android.widget.Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }
}
