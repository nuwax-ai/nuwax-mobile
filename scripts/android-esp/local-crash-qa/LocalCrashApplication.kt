package com.nuwax.qa.localcrash

import io.dcloud.uniapp.UniApplication
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.net.UnknownHostException
import java.io.IOException

class LocalCrashApplication : UniApplication() {
    override fun onCreate() {
        // OkHttp calls the selector before DNS. Return its ordinary offline failure
        // before Android turns a DNS query without INTERNET into a fatal SecurityException.
        ProxySelector.setDefault(object : ProxySelector() {
            override fun select(uri: URI): List<Proxy> {
                throw UnknownHostException("Network disabled in the offline Nuwax QA build")
            }
            override fun connectFailed(uri: URI, address: SocketAddress, error: IOException) = Unit
        })
        super.onCreate()
        LocalCrashReports.start(this)
    }
}
