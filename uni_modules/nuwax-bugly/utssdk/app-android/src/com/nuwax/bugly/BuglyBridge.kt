package com.nuwax.bugly

import android.content.Context
import android.os.Build
import com.tencent.bugly.crashreport.CrashReport

object BuglyBridge {
    fun start(context: Context, appId: String, serviceHost: String, environment: String) {
        val strategy = CrashReport.UserStrategy(context)
        strategy.setBuglyLogUpload(false)
        strategy.setEnableUserInfo(false)
        strategy.setEnableNativeCrashMonitor(true)
        strategy.setEnableANRCrashMonitor(true)
        strategy.setAppChannel(serviceHost)
        strategy.setReplaceOldChannel(true)
        CrashReport.setPersonalInfoCollectEnable(false)
        CrashReport.setCollectPrivacyInfo(context, false)
        CrashReport.setAnrProcessInfoCollectEnable(false)
        CrashReport.initCrashReport(context, appId, false, strategy)
        updateService(context, serviceHost, environment)
        // The SDK masks its built-in model field when optional collection is disabled.
        val deviceModel = Build.MODEL.trim()
        if (deviceModel.isNotEmpty()) {
            CrashReport.putUserData(context, "device_model", deviceModel)
        }
    }

    fun updateService(context: Context, serviceHost: String, environment: String) {
        CrashReport.setAppChannel(context, serviceHost)
        CrashReport.putUserData(context, "service_host", serviceHost)
        CrashReport.putUserData(context, "environment", environment)
    }

    fun stop() {
        CrashReport.closeBugly()
    }
}
