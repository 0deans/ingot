package me.odean.ingot

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostDemandTest {
    @Test
    fun remoteListenerSurvivesLocalServerShutdown() {
        val local = HostNotice("Local server", "Running")
        val both = HostDemand(remote = true, local = local)
        val idle = both.copy(local = null)
        assertTrue(idle.required)
        assertFalse(idle.copy(remote = false).required)
        assertEquals(local, both.copy(remote = false).notice())
        assertTrue(both.notice().detail.contains(local.detail))
        assertFalse(idle.notice().detail.contains(local.detail))
        assertTrue(both.copy(remote = false).required)
    }
}
