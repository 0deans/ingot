import { emit } from "@tauri-apps/api/event"
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks"
import { afterEach, expect, test } from "vitest"
import { createTauRPCProxy } from "@/bindings"

interface RecordedIpcCall {
	command: string
	args: unknown
}

interface TauriInternalsWithCallback {
	runCallback: (id: number, data: unknown) => void
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
	return typeof value === "object" && value !== null
}

const hasRunCallback = (value: unknown): value is TauriInternalsWithCallback => {
	return isRecord(value) && typeof value.runCallback === "function"
}

const getStringProperty = (args: unknown, key: string): string | undefined => {
	if (!isRecord(args)) {
		return undefined
	}
	const value = args[key]
	return typeof value === "string" ? value : undefined
}

const getNumberProperty = (args: unknown, key: string): number | undefined => {
	if (!isRecord(args)) {
		return undefined
	}
	const value = args[key]
	return typeof value === "number" ? value : undefined
}

afterEach(() => {
	clearMocks()
})

test("settings namespace sends the existing named arguments and unwraps success", async () => {
	const calls: RecordedIpcCall[] = []
	const memory = { minRamMb: 1024, maxRamMb: 8192 }
	mockIPC((command, args) => {
		calls.push({ command, args })
		return memory
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.settings.set_memory_settings(1024, 8192)).resolves.toEqual(memory)
	expect(calls).toEqual([
		{
			command: "TauRPC__settings.set_memory_settings",
			args: { min_ram_mb: 1024, max_ram_mb: 8192 },
		},
	])
	expect(() => {
		return Reflect.get(rpc, "set_memory_settings")
	}).toThrow(/not found/)
})

test("expected settings failures return typed error envelopes", async () => {
	const apiError = { kind: "invalidInput", message: "Invalid launcher behavior: typo" }
	mockIPC(() => {
		return Promise.reject(apiError)
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.settings.set_launcher_behavior("typo")).rejects.toEqual(apiError)
})

test("namespaced events deliver payloads, filter other routes, and unsubscribe", async () => {
	const listeners = new Set<number>()
	const removals: RecordedIpcCall["args"][] = []

	// The installed event mock uses `id` for unlisten; the real API sends
	// `eventId`. Model the actual event-plugin contract at the invoke boundary.
	mockIPC((command, args) => {
		if (command === "plugin:event|listen") {
			const handler = getNumberProperty(args, "handler")
			if (handler !== undefined) {
				listeners.add(handler)
			}
			return handler
		}
		if (command === "plugin:event|emit") {
			const internals: unknown = Reflect.get(window, "__TAURI_INTERNALS__")
			if (!hasRunCallback(internals)) {
				throw new Error("Missing __TAURI_INTERNALS__.runCallback")
			}
			for (const id of listeners) {
				internals.runCallback(id, args)
			}
			return
		}
		if (command === "plugin:event|unlisten") {
			removals.push(args)
			const eventId = getNumberProperty(args, "eventId")
			if (eventId !== undefined) {
				listeners.delete(eventId)
			}
			return
		}
		throw new Error(`Unexpected invoke: ${command}`)
	})

	const rpc = createTauRPCProxy()
	const received: Array<{ minRamMb: number; maxRamMb: number }> = []
	const unlisten = await rpc.events.on_memory_changed.on((memory) => {
		received.push(memory)
	})
	const memory = { minRamMb: 2048, maxRamMb: 4096 }
	const payload = (eventName: string) => {
		return { event_name: eventName, event: { input_type: memory } }
	}

	await emit("TauRpc_event", payload("on_memory_changed"))
	expect(received).toEqual([])
	await emit("TauRpc_event", payload("events.on_memory_changed"))
	expect(received).toEqual([memory])

	await unlisten()
	expect(listeners.size).toBe(0)
	expect(removals).toHaveLength(1)
	expect(getStringProperty(removals[0], "event")).toBe("TauRpc_event")

	await emit("TauRpc_event", payload("events.on_memory_changed"))
	expect(received).toEqual([memory])
	expect(() => {
		return Reflect.get(rpc, "on_memory_changed")
	}).toThrow(/not found/)
})

test("application commands use their new namespace", async () => {
	const calls: RecordedIpcCall[] = []
	mockIPC((command, args) => {
		calls.push({ command, args })
		return "hello"
	})

	await expect(createTauRPCProxy().app.greet("world")).resolves.toBe("hello")
	expect(calls).toEqual([{ command: "TauRPC__app.greet", args: { name: "world" } }])
})

test("account and skin namespaces preserve positional arguments and typed error envelopes", async () => {
	const calls: RecordedIpcCall[] = []
	const apiError = { kind: "notFound", message: "Account not found" }
	mockIPC((command, args) => {
		calls.push({ command, args })
		if (command === "TauRPC__accounts.set_active_account") {
			return Promise.reject(apiError)
		}
		return null
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.accounts.reorder_accounts(["offline:b", "offline:a"])).resolves.toBeNull()
	await expect(rpc.accounts.microsoft_login_cancel()).resolves.toBeNull()
	await expect(rpc.skins.apply_ely_skin("ely:123", 42, null)).resolves.toBeNull()
	await expect(rpc.skins.upload_microsoft_skin("microsoft:123", "image", true)).resolves.toBeNull()
	await expect(rpc.accounts.set_active_account("missing")).rejects.toEqual(apiError)

	expect(calls).toEqual([
		{
			command: "TauRPC__accounts.reorder_accounts",
			args: { account_ids: ["offline:b", "offline:a"] },
		},
		{ command: "TauRPC__accounts.microsoft_login_cancel", args: {} },
		{
			command: "TauRPC__skins.apply_ely_skin",
			args: { account_id: "ely:123", skin_id: 42, password: null },
		},
		{
			command: "TauRPC__skins.upload_microsoft_skin",
			args: { account_id: "microsoft:123", image_base64: "image", is_slim: true },
		},
		{ command: "TauRPC__accounts.set_active_account", args: { account_id: "missing" } },
	])
	expect(() => {
		return Reflect.get(rpc, "get_accounts")
	}).toThrow(/not found/)
	expect(() => {
		return Reflect.get(rpc, "apply_ely_skin")
	}).toThrow(/not found/)
})

test("instance and server commands route through their namespaces", async () => {
	const calls: RecordedIpcCall[] = []
	mockIPC((command, args) => {
		calls.push({ command, args })
		return null
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.instances.kill_instance("instance-id")).resolves.toBeNull()
	await expect(rpc.instances.create_instance_shortcut("instance-id", "desktop")).resolves.toBeNull()
	expect(calls).toEqual([
		{ command: "TauRPC__instances.kill_instance", args: { instance_id: "instance-id" } },
		{
			command: "TauRPC__instances.create_instance_shortcut",
			args: { instance_id: "instance-id", location: "desktop" },
		},
	])
	expect(() => {
		return Reflect.get(rpc, "kill_instance")
	}).toThrow(/not found/)
})

test("Microsoft cancellation cleanup failures return typed error envelopes", async () => {
	const apiError = { kind: "incompleteRecovery", message: "pending grant cleanup failed" }
	mockIPC(() => {
		return Promise.reject(apiError)
	})

	await expect(createTauRPCProxy().accounts.microsoft_login_cancel()).rejects.toEqual(apiError)
})

test("pending Microsoft sign-in metadata and explicit tickets use the accounts namespace", async () => {
	const calls: RecordedIpcCall[] = []
	const pending = { ticket: "opaque-ticket", createdAt: 1000, expiresAt: 87400, status: "Ready" }
	const apiError = { kind: "invalidInput", message: "sign-in expired" }
	mockIPC((command, args) => {
		calls.push({ command, args })
		if (command === "TauRPC__accounts.get_pending_microsoft_login") {
			return pending
		}
		if (command === "TauRPC__accounts.resume_microsoft_login") {
			return Promise.reject(apiError)
		}
		return null
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.accounts.get_pending_microsoft_login()).resolves.toEqual(pending)
	await expect(rpc.accounts.resume_microsoft_login(pending.ticket)).rejects.toEqual(apiError)
	await expect(rpc.accounts.discard_pending_microsoft_login(pending.ticket)).resolves.toBeNull()
	expect(calls).toEqual([
		{ command: "TauRPC__accounts.get_pending_microsoft_login", args: {} },
		{ command: "TauRPC__accounts.resume_microsoft_login", args: { ticket: pending.ticket } },
		{
			command: "TauRPC__accounts.discard_pending_microsoft_login",
			args: { ticket: pending.ticket },
		},
	])
})

test("version change recovery commands route to their instances and servers namespaces", async () => {
	const calls: RecordedIpcCall[] = []
	const dummyConfig = { id: "test-id", name: "Test", gameVersion: "1.20.1" }
	mockIPC((command, args) => {
		calls.push({ command, args })
		return dummyConfig
	})

	const rpc = createTauRPCProxy()
	await expect(
		rpc.instances.version_change.recover_instance_version_change("inst-1"),
	).resolves.toEqual(dummyConfig)
	await expect(rpc.servers.version_change.recover_server_version_change("srv-1")).resolves.toEqual(
		dummyConfig,
	)

	expect(calls).toEqual([
		{
			command: "TauRPC__instances.version_change.recover_instance_version_change",
			args: { instance_id: "inst-1" },
		},
		{
			command: "TauRPC__servers.version_change.recover_server_version_change",
			args: { server_id: "srv-1" },
		},
	])
})

test("version change transaction status commands route to instances and servers namespaces", async () => {
	const calls: RecordedIpcCall[] = []
	const dummyStatus = {
		phase: "rollbackFailed",
		isIncomplete: true,
		canRecover: true,
		backup: null,
		error: "Restoration interrupted",
	}
	mockIPC((command, args) => {
		calls.push({ command, args })
		return dummyStatus
	})

	const rpc = createTauRPCProxy()
	await expect(
		rpc.instances.version_change.get_instance_version_transaction_status("inst-1"),
	).resolves.toEqual(dummyStatus)
	await expect(
		rpc.servers.version_change.get_server_version_transaction_status("srv-1"),
	).resolves.toEqual(dummyStatus)

	expect(calls).toEqual([
		{
			command: "TauRPC__instances.version_change.get_instance_version_transaction_status",
			args: { instance_id: "inst-1" },
		},
		{
			command: "TauRPC__servers.version_change.get_server_version_transaction_status",
			args: { server_id: "srv-1" },
		},
	])
})

test("instances.logs commands route through their namespace and preserve arguments", async () => {
	const calls: RecordedIpcCall[] = []
	const pasteResult = {
		provider: "mclogs",
		id: "abc1234",
		url: "https://mclo.gs/abc1234",
		rawUrl: "https://api.mclo.gs/1/raw/abc1234",
	}
	mockIPC((command, args) => {
		calls.push({ command, args })
		if (command === "TauRPC__instances.logs.upload_log_paste") {
			return pasteResult
		}
		return []
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.instances.logs.get_live_instance_logs("inst-1")).resolves.toEqual([])
	await expect(rpc.instances.logs.list_instance_log_files("inst-1")).resolves.toEqual([])
	await expect(rpc.instances.logs.upload_log_paste("log text", "mclogs")).resolves.toEqual(
		pasteResult,
	)

	expect(calls).toEqual([
		{
			command: "TauRPC__instances.logs.get_live_instance_logs",
			args: { instance_id: "inst-1" },
		},
		{
			command: "TauRPC__instances.logs.list_instance_log_files",
			args: { instance_id: "inst-1" },
		},
		{
			command: "TauRPC__instances.logs.upload_log_paste",
			args: { content: "log text", provider: "mclogs" },
		},
	])
})

test("remote namespace routes commands and pairing events with typed errors", async () => {
	const calls: RecordedIpcCall[] = []
	const remoteSettings = {
		hostState: { status: "disabled" },
		hostEnabled: false,
		requestedMode: "lanOnly",
		effectiveMode: null,
		lanScope: "localInterfaces",
		lanDiscoveryActive: false,
		localListenAddresses: [],
		customRelayUrl: null,
		relayPolicy: "disabled",
		localPeerId: null,
		internetSupported: false,
		publicInternetSupported: false,
		customRelaySupported: true,
		internetGatedReason: "gated",
		hostingSupported: true,
		activeInboundSessions: 0,
		activeOutboundSessions: 0,
		pairingActive: false,
	}
	const apiError = { kind: "storageFailure", message: "revocation unpersisted" }

	mockIPC((command, args) => {
		calls.push({ command, args })
		if (command === "TauRPC__remote.get_remote_settings") {
			return remoteSettings
		}
		if (command === "TauRPC__remote.revoke_peer") {
			return Promise.reject(apiError)
		}
		return null
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.remote.get_remote_settings()).resolves.toEqual(remoteSettings)
	await expect(rpc.remote.set_grant("aa".repeat(32), "srv-1", "admin")).resolves.toBeNull()
	await expect(rpc.remote.revoke_peer("aa".repeat(32))).rejects.toEqual(apiError)

	expect(calls).toEqual([
		{ command: "TauRPC__remote.get_remote_settings", args: {} },
		{
			command: "TauRPC__remote.set_grant",
			args: { peer_id: "aa".repeat(32), server_id: "srv-1", level: "admin" },
		},
		{ command: "TauRPC__remote.revoke_peer", args: { peer_id: "aa".repeat(32) } },
	])
	expect(() => {
		return Reflect.get(rpc, "get_remote_settings")
	}).toThrow(/not found/)
})

test("remote control session and subscription commands preserve arguments and events", async () => {
	const calls: RecordedIpcCall[] = []
	const connectResult = {
		sessionId: "session-1",
		peerId: "aa".repeat(32),
		state: "connected",
		pathKind: "direct",
		negotiatedCapabilities: ["catalog", "metrics", "statusStream", "metricsStream", "logStream"],
	}
	const serversPage = {
		sessionId: "session-1",
		peerId: "aa".repeat(32),
		servers: [],
		nextCursor: null,
		grantRevision: "1",
		authorized: true,
	}
	const subscribeResult = {
		subscriptionId: "sub-1",
		sessionId: "session-1",
		serverId: "srv-1",
		kind: "logs",
		baselineCursor: 0,
		baseline: { kind: "logs" },
	}

	mockIPC((command, args) => {
		calls.push({ command, args })
		if (command === "TauRPC__remote.connect_peer") {
			return connectResult
		}
		if (command === "TauRPC__remote.list_remote_servers") {
			return serversPage
		}
		if (command === "TauRPC__remote.subscribe_remote") {
			return subscribeResult
		}
		return null
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.remote.connect_peer("aa".repeat(32))).resolves.toEqual(connectResult)
	await expect(rpc.remote.list_remote_servers("session-1", null, 32)).resolves.toEqual(serversPage)
	await expect(rpc.remote.subscribe_remote("session-1", "srv-1", "logs")).resolves.toEqual(
		subscribeResult,
	)
	await expect(rpc.remote.unsubscribe_remote("session-1", "sub-1")).resolves.toBeNull()
	await expect(rpc.remote.disconnect_peer("session-1")).resolves.toBeNull()

	expect(calls).toEqual([
		{ command: "TauRPC__remote.connect_peer", args: { peer_id: "aa".repeat(32) } },
		{
			command: "TauRPC__remote.list_remote_servers",
			args: { session_id: "session-1", cursor: null, limit: 32 },
		},
		{
			command: "TauRPC__remote.subscribe_remote",
			args: { session_id: "session-1", server_id: "srv-1", kind: "logs" },
		},
		{
			command: "TauRPC__remote.unsubscribe_remote",
			args: { session_id: "session-1", subscription_id: "sub-1" },
		},
		{ command: "TauRPC__remote.disconnect_peer", args: { session_id: "session-1" } },
	])
})

test("remote D2 action and local audit commands route through the remote namespace", async () => {
	const calls: RecordedIpcCall[] = []
	const opResult = {
		operationId: "op-1",
		serverId: "srv-1",
		action: "start",
		status: { kind: "succeeded" },
		acceptedAtUnixMs: 1_700_000_000_000,
		completedAtUnixMs: 1_700_000_000_500,
	}
	const auditPage = {
		entries: [],
		nextCursor: null,
		totalRetained: 0,
	}

	mockIPC((command, args) => {
		calls.push({ command, args })
		if (command === "TauRPC__remote.list_local_audit") {
			return auditPage
		}
		return opResult
	})

	const rpc = createTauRPCProxy()
	await expect(
		rpc.remote.run_remote_action("session-1", "srv-1", "op-1", { kind: "start" }),
	).resolves.toEqual(opResult)
	await expect(
		rpc.remote.run_remote_action("session-1", "srv-1", "op-2", {
			kind: "consoleCommand",
			command: "say hi",
		}),
	).resolves.toEqual(opResult)
	await expect(
		rpc.remote.run_remote_action("session-1", "srv-1", "op-3", {
			kind: "playerAdmin",
			verb: "whitelistAdd",
			target: "Steve",
		}),
	).resolves.toEqual(opResult)
	await expect(rpc.remote.get_remote_operation("session-1", "op-1")).resolves.toEqual(opResult)
	await expect(rpc.remote.list_local_audit("cursor-1", 25)).resolves.toEqual(auditPage)

	expect(calls).toEqual([
		{
			command: "TauRPC__remote.run_remote_action",
			args: {
				session_id: "session-1",
				server_id: "srv-1",
				operation_id: "op-1",
				action: { kind: "start" },
			},
		},
		{
			command: "TauRPC__remote.run_remote_action",
			args: {
				session_id: "session-1",
				server_id: "srv-1",
				operation_id: "op-2",
				action: { kind: "consoleCommand", command: "say hi" },
			},
		},
		{
			command: "TauRPC__remote.run_remote_action",
			args: {
				session_id: "session-1",
				server_id: "srv-1",
				operation_id: "op-3",
				action: { kind: "playerAdmin", verb: "whitelistAdd", target: "Steve" },
			},
		},
		{
			command: "TauRPC__remote.get_remote_operation",
			args: { session_id: "session-1", operation_id: "op-1" },
		},
		{
			command: "TauRPC__remote.list_local_audit",
			args: { cursor: "cursor-1", limit: 25 },
		},
	])
})

test("remote E2 custom relay commands route with exact argument names", async () => {
	const calls: RecordedIpcCall[] = []
	const updatedSettings = {
		hostState: { status: "disabled" },
		hostEnabled: false,
		requestedMode: "lanOnly",
		effectiveMode: null,
		lanScope: "localInterfaces",
		lanDiscoveryActive: false,
		localListenAddresses: [],
		customRelayUrl: "https://relay.example.com/",
		relayPolicy: "disabled",
		localPeerId: null,
		internetSupported: true,
		publicInternetSupported: false,
		customRelaySupported: true,
		internetGatedReason: null,
		hostingSupported: true,
		activeInboundSessions: 0,
		activeOutboundSessions: 0,
		pairingActive: false,
	}

	mockIPC((command, args) => {
		calls.push({ command, args })
		return updatedSettings
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.remote.set_custom_relay("https://relay.example.com")).resolves.toEqual(
		updatedSettings,
	)
	await expect(rpc.remote.clear_custom_relay()).resolves.toEqual(updatedSettings)

	expect(calls).toEqual([
		{
			command: "TauRPC__remote.set_custom_relay",
			args: { url: "https://relay.example.com" },
		},
		{
			command: "TauRPC__remote.clear_custom_relay",
			args: {},
		},
	])
})

test("remote F1-F4 commands route with exact argument names", async () => {
	const calls: RecordedIpcCall[] = []
	const unresolvedOp = {
		peerId: "aa".repeat(32),
		operationId: "op-1-abcd",
		serverId: "srv-1",
		actionCategory: "start",
		status: { kind: "uncertain" },
		outcomeDetail: null,
		issuedAtUnixMs: 1_700_000_000_000,
		createdAtUnixMs: 1_700_000_000_001,
		expiresAtUnixMs: 1_700_000_300_001,
		updatedAtUnixMs: 1_700_000_000_002,
	}
	const reconciledOp = { ...unresolvedOp, status: { kind: "succeeded" } }
	const attempt = {
		attemptId: "attempt-1",
		role: "joiner",
		state: { phase: "paired", peerId: "aa".repeat(32) },
		expiresAtUnixMs: 1_700_000_120_000,
	}
	const pairedPeer = {
		peerId: "aa".repeat(32),
		displayName: "Host",
		pairedAtUnixMs: 1_700_000_000_000,
		lastContactUnixMs: null,
		grants: [],
		lastKnownAddresses: [],
		manualAddresses: ["192.168.1.50:42000"],
	}

	mockIPC((command, args) => {
		calls.push({ command, args })
		if (command === "TauRPC__remote.list_unresolved_operations") {
			return [unresolvedOp]
		}
		if (command === "TauRPC__remote.reconcile_unresolved_operation") {
			return reconciledOp
		}
		if (command === "TauRPC__remote.complete_pending_pairing") {
			return attempt
		}
		if (command === "TauRPC__remote.set_peer_addresses") {
			return pairedPeer
		}
		return null
	})

	const rpc = createTauRPCProxy()
	await expect(rpc.remote.list_unresolved_operations()).resolves.toEqual([unresolvedOp])
	await expect(
		rpc.remote.reconcile_unresolved_operation("aa".repeat(32), "op-1-abcd", {
			kind: "confirmedFailed",
			reason: "timeout",
		}),
	).resolves.toEqual(reconciledOp)
	await expect(rpc.remote.complete_pending_pairing("attempt-1")).resolves.toEqual(attempt)
	await expect(
		rpc.remote.set_peer_addresses("aa".repeat(32), ["192.168.1.50:42000"]),
	).resolves.toEqual(pairedPeer)

	expect(calls).toEqual([
		{ command: "TauRPC__remote.list_unresolved_operations", args: {} },
		{
			command: "TauRPC__remote.reconcile_unresolved_operation",
			args: {
				peer_id: "aa".repeat(32),
				operation_id: "op-1-abcd",
				resolution: { kind: "confirmedFailed", reason: "timeout" },
			},
		},
		{
			command: "TauRPC__remote.complete_pending_pairing",
			args: { attempt_id: "attempt-1" },
		},
		{
			command: "TauRPC__remote.set_peer_addresses",
			args: { peer_id: "aa".repeat(32), addresses: ["192.168.1.50:42000"] },
		},
	])
})
