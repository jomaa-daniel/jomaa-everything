package com.danieljomaa.devicepanel.domain

import com.danieljomaa.devicepanel.data.CachedTarget
import com.danieljomaa.devicepanel.data.CommandRequest
import com.danieljomaa.devicepanel.data.DevicePanelApi
import com.danieljomaa.devicepanel.data.DevicePanelException
import com.danieljomaa.devicepanel.data.RoomChanges
import com.danieljomaa.devicepanel.data.RoomState
import com.danieljomaa.devicepanel.data.SessionStore
import com.danieljomaa.devicepanel.data.SharedStateStore
import com.danieljomaa.devicepanel.data.validateServerUrl

/** Sends a command to the last room the app showed, for the home-screen widget. */
class IntentCommandService(
    private val api: DevicePanelApi,
    private val sessionStore: SessionStore,
    private val stateStore: SharedStateStore,
) {
    suspend fun apply(changes: RoomChanges): CachedTarget {
        val session = sessionStore.load() ?: throw DevicePanelException.AuthenticationRequired
        val url = stateStore.serverUrl()?.let { validateServerUrl(it) } ?: throw DevicePanelException.InvalidServerUrl
        val target = stateStore.selectedTarget() ?: throw DevicePanelException.InvalidResponse
        val current = target.room()
            ?: RoomState.from(api.state(url, session.token, target.id))
            ?: throw DevicePanelException.InvalidResponse
        val next = current.applying(changes)
        try {
            api.command(
                url,
                session.token,
                target.id,
                CommandRequest.from(changes, stateStore.clientId(), stateStore.nextRevision()),
            )
        } catch (error: DevicePanelException.DevicesFailed) {
            save(target, next.afterFailure(current, error.failed.keys))
            throw error
        }
        return save(target, next)
    }

    private fun save(target: CachedTarget, room: RoomState): CachedTarget =
        target.copy(state = room.toLightState(), devices = room.devices).also(stateStore::saveSelectedTarget)
}
