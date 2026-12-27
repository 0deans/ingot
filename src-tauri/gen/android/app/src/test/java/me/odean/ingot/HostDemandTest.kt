package me.odean.ingot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostDemandTest {
    @Test
    fun listenerFailureKeepsServiceAliveWithoutClaimingToListen() {
        val host = HostDemand(remote = RemoteListener.LISTENING)
        val interrupted = host.copy(remote = RemoteListener.UNAVAILABLE)
        assertTrue(interrupted.required)
        assertFalse(interrupted.notice().detail.contains("Listening"))
        assertTrue(host.notice().detail.contains("Listening"))
        val local = HostNotice("Server", "Running")
        assertFalse(interrupted.copy(local = local).notice().detail.contains("Listening"))
    }

    @Test
    fun remoteListenerSurvivesLocalServerShutdown() {
        val local = HostNotice("Local server", "Running")
        val both = HostDemand(remote = RemoteListener.LISTENING, local = local)
        val idle = both.copy(local = null)
        assertTrue(idle.required)
        assertFalse(idle.copy(remote = RemoteListener.OFF).required)
        assertEquals(local, both.copy(remote = RemoteListener.OFF).notice())
        assertTrue(both.notice().detail.contains(local.detail))
        assertFalse(idle.notice().detail.contains(local.detail))
        assertTrue(both.copy(remote = RemoteListener.OFF).required)
    }
}
