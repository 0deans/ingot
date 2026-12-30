import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type {
	RemoteAuditPage,
	RemoteBeginPairingResult,
	RemoteConnectivityMode,
	RemoteGrantLevel,
	RemotePairedPeer,
	RemotePairingAttempt,
	RemoteReconciliationResolution,
	RemoteSettings,
	RemoteTrustSummary,
	RemoteUnresolvedOperation,
	ServerConfig,
} from "@/bindings"
import RemoteAccessSettingsPage from "@/features/settings/RemoteAccessSettingsPage"

const { remoteApi, serversApi, eventListeners } = vi.hoisted(() => {
	return {
		remoteApi: {
			get_remote_settings: vi.fn<() => Promise<RemoteSettings>>(),
			set_host_enabled: vi.fn<(enabled: boolean) => Promise<RemoteSettings>>(),
			set_connectivity: vi.fn<(mode: RemoteConnectivityMode) => Promise<RemoteSettings>>(),
			set_custom_relay: vi.fn<(url: string) => Promise<RemoteSettings>>(),
			clear_custom_relay: vi.fn<() => Promise<RemoteSettings>>(),
			begin_pairing: vi.fn<() => Promise<RemoteBeginPairingResult>>(),
			join_pairing: vi.fn<(invitation: string) => Promise<RemotePairingAttempt>>(),
			confirm_pairing: vi.fn<(attemptId: string) => Promise<RemotePairingAttempt>>(),
			complete_pending_pairing: vi.fn<(attemptId: string) => Promise<RemotePairingAttempt>>(),
			cancel_pairing: vi.fn<(attemptId: string) => Promise<RemotePairingAttempt>>(),
			reject_pairing_mismatch: vi.fn<(attemptId: string) => Promise<RemotePairingAttempt>>(),
			list_peers: vi.fn<() => Promise<RemoteTrustSummary>>(),
			list_local_audit:
				vi.fn<(cursor: string | null, limit: number | null) => Promise<RemoteAuditPage>>(),
			list_unresolved_operations: vi.fn<() => Promise<RemoteUnresolvedOperation[]>>(),
			reconcile_unresolved_operation:
				vi.fn<
					(
						peerId: string,
						operationId: string,
						resolution: RemoteReconciliationResolution,
					) => Promise<RemoteUnresolvedOperation>
				>(),
			set_grant:
				vi.fn<
					(peerId: string, serverId: string, level: RemoteGrantLevel) => Promise<RemoteTrustSummary>
				>(),
			set_peer_addresses:
				vi.fn<(peerId: string, addresses: string[]) => Promise<RemotePairedPeer>>(),
			revoke_peer: vi.fn<(peerId: string) => Promise<RemoteTrustSummary>>(),
		},
		serversApi: {
			get_servers: vi.fn<() => Promise<ServerConfig[]>>(),
		},
		eventListeners: new Set<(event: RemotePairingAttempt) => void>(),
	}
})

vi.mock("@/shared/api/rpc", () => {
	return {
		rpc: {
			remote: remoteApi,
			servers: serversApi,
			events: {
				on_remote_pairing_changed: {
					on: vi.fn((listener: (event: RemotePairingAttempt) => void) => {
						eventListeners.add(listener)
						return Promise.resolve(() => {
							eventListeners.delete(listener)
						})
					}),
				},
			},
		},
	}
})

const PEER_A = "aa".repeat(32)
const PEER_B = "bb".repeat(32)

const BASE_SETTINGS: RemoteSettings = {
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
	internetGatedReason: "Internet mode is gated until relay validation completes.",
	hostingSupported: true,
	activeInboundSessions: 0,
	activeOutboundSessions: 0,
	pairingActive: false,
}

const SAMPLE_SERVERS: ServerConfig[] = [
	{
		id: "srv-alpha",
		name: "Survival Alpha",
		core: "paper",
		gameVersion: "1.21.4",
		buildNumber: null,
		port: 25565,
		memoryMinMb: 1024,
		memoryMaxMb: 4096,
		icon: null,
		javaPath: null,
		jvmArgs: null,
		autoStart: null,
		sleepEnabled: null,
		idleTimeoutSeconds: null,
		internalPort: null,
		playitEnabled: null,
		playitSecretKey: null,
		lastRunAt: null,
		createdAt: 1000,
	},
]

const renderPage = () => {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
		},
	})
	const view = render(
		<QueryClientProvider client={queryClient}>
			<RemoteAccessSettingsPage />
		</QueryClientProvider>,
	)
	return { queryClient, ...view }
}

beforeEach(() => {
	eventListeners.clear()
	remoteApi.get_remote_settings.mockReset().mockResolvedValue(BASE_SETTINGS)
	remoteApi.set_host_enabled.mockReset().mockResolvedValue({
		...BASE_SETTINGS,
		hostState: { status: "listening" },
		hostEnabled: true,
		effectiveMode: "lanOnly",
		localPeerId: PEER_A,
	})
	remoteApi.set_connectivity.mockReset().mockResolvedValue(BASE_SETTINGS)
	remoteApi.set_custom_relay.mockReset()
	remoteApi.clear_custom_relay.mockReset()
	remoteApi.begin_pairing.mockReset()
	remoteApi.join_pairing.mockReset()
	remoteApi.confirm_pairing.mockReset()
	remoteApi.complete_pending_pairing.mockReset()
	remoteApi.cancel_pairing.mockReset()
	remoteApi.reject_pairing_mismatch.mockReset()
	remoteApi.list_peers.mockReset().mockResolvedValue({
		grantRevision: "1",
		localPeerId: null,
		peers: [],
		pendingPairing: null,
	})
	remoteApi.list_local_audit.mockReset().mockResolvedValue({
		entries: [],
		nextCursor: null,
		totalRetained: 0,
	})
	remoteApi.list_unresolved_operations.mockReset().mockResolvedValue([])
	remoteApi.reconcile_unresolved_operation.mockReset()
	remoteApi.set_grant.mockReset()
	remoteApi.set_peer_addresses.mockReset()
	remoteApi.revoke_peer.mockReset()
	serversApi.get_servers.mockReset().mockResolvedValue(SAMPLE_SERVERS)
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
	delete window.__INGOT_ON_QR_SCAN_RESULT__
	vi.restoreAllMocks()
})

describe("RemoteAccessSettingsPage", () => {
	it("renders hosting & connectivity state, gates internet mode, and toggles hosting", async () => {
		const user = userEvent.setup()
		renderPage()

		const hostSwitch = await screen.findByRole("switch", { name: "Enable inbound remote hosting" })
		expect(await screen.findByText(/Internet mode is currently unavailable/)).toBeTruthy()
		const internetButton = screen.getByRole("button", { name: "Internet" })
		expect(internetButton).toHaveProperty("disabled", true)

		await user.click(hostSwitch)

		expect(remoteApi.set_host_enabled).toHaveBeenCalledWith(true)
		await waitFor(() => {
			expect(hostSwitch.getAttribute("aria-checked")).toBe("true")
		})
		await user.click(
			screen.getByRole("button", { name: "Network details, custom relay & device ID" }),
		)
		expect(await screen.findByText(PEER_A)).toBeTruthy()
	})

	it("renders transient QR SVG on begin_pairing, keeps invitation out of query cache/URL, and expires cleanly", async () => {
		const now = 1_700_000_000_000
		vi.useFakeTimers({ now, shouldAdvanceTime: true })

		const secretInvite = `ingot-pair:v1;id=${"11".repeat(16)};secret=${"22".repeat(32)};peer=${PEER_A};addrs=127.0.0.1:41001`
		remoteApi.begin_pairing.mockResolvedValue({
			attempt: {
				attemptId: "11".repeat(16),
				role: "inviter",
				state: { phase: "awaitingJoiner" },
				expiresAtUnixMs: now + 2_000,
			},
			invitation: secretInvite,
		})

		const { queryClient } = renderPage()

		const createButton = await screen.findByRole("button", { name: "Create Invitation" })
		fireEvent.click(createButton)

		const qrImg = await screen.findByRole("img", { name: "Pairing invitation QR code" })
		expect(qrImg.tagName.toLowerCase()).toBe("svg")
		expect(document.querySelector("canvas")).toBeNull()
		expect(screen.getByText(secretInvite)).toBeTruthy()
		expect(screen.getByText("Expires in 2s")).toBeTruthy()

		// Invitation must never enter TanStack Query cache, mutation cache, URL, or localStorage
		const serializedQueries = JSON.stringify(
			queryClient
				.getQueryCache()
				.getAll()
				.map((q) => {
					return { key: q.queryKey, data: q.state.data }
				}),
		)
		const serializedMutations = JSON.stringify(
			queryClient
				.getMutationCache()
				.getAll()
				.map((m) => {
					return { vars: m.state.variables, data: m.state.data }
				}),
		)
		expect(serializedQueries).not.toContain(secretInvite)
		expect(serializedMutations).not.toContain(secretInvite)
		expect(window.location.href).not.toContain("ingot-pair")
		expect(window.location.href).not.toContain("22".repeat(32))

		// Advance past expiry
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2_500)
		})

		expect(screen.getByText(/This pairing invitation expired/)).toBeTruthy()
		expect(screen.queryByRole("img", { name: "Pairing invitation QR code" })).toBeNull()
		expect(screen.queryByText(secretInvite)).toBeNull()
	})

	it("joins via paste, shows SAS code, requires explicit confirm, and updates peers on paired event", async () => {
		const secretInvite = `ingot-pair:v1;id=${"12".repeat(16)};secret=${"34".repeat(32)};peer=${PEER_B};addrs=127.0.0.1:41002`
		const attemptId = "12".repeat(16)

		remoteApi.join_pairing.mockResolvedValue({
			attemptId,
			role: "joiner",
			state: {
				phase: "comparing",
				peerId: PEER_B,
				sasCode: "482910",
				localConfirmed: false,
				peerConfirmed: false,
			},
			expiresAtUnixMs: Date.now() + 120_000,
		})
		remoteApi.confirm_pairing.mockResolvedValue({
			attemptId,
			role: "joiner",
			state: {
				phase: "comparing",
				peerId: PEER_B,
				sasCode: "482910",
				localConfirmed: true,
				peerConfirmed: false,
			},
			expiresAtUnixMs: Date.now() + 120_000,
		})

		const user = userEvent.setup()
		renderPage()

		const input = await screen.findByLabelText("Paste invitation from another device")
		fireEvent.change(input, { target: { value: secretInvite } })
		await user.click(screen.getByRole("button", { name: "Join Pairing" }))

		expect(remoteApi.join_pairing).toHaveBeenCalledWith(secretInvite)
		expect(input).toHaveProperty("value", "")
		expect((await screen.findByTestId("pairing-sas-code")).textContent).toBe("482910")
		expect(remoteApi.confirm_pairing).not.toHaveBeenCalled()

		await user.click(screen.getByRole("button", { name: "Codes Match — Confirm" }))
		expect(remoteApi.confirm_pairing).toHaveBeenCalledWith(attemptId)

		remoteApi.list_peers.mockResolvedValue({
			grantRevision: "2",
			localPeerId: PEER_A,
			peers: [
				{
					peerId: PEER_B,
					displayName: "Steam Deck",
					pairedAtUnixMs: 1_700_000_000_000,
					lastContactUnixMs: null,
					grants: [],
					lastKnownAddresses: [],
					manualAddresses: [],
				},
			],
			pendingPairing: null,
		})

		await act(async () => {
			for (const listener of eventListeners) {
				listener({
					attemptId,
					role: "joiner",
					state: { phase: "paired", peerId: PEER_B },
					expiresAtUnixMs: Date.now() + 120_000,
				})
			}
		})

		expect(await screen.findByText(/Paired with/)).toBeTruthy()
		expect(await screen.findByText("Steam Deck")).toBeTruthy()
		expect(screen.getByText("Last contact: Never")).toBeTruthy()
	})

	it("supports cancellation and SAS mismatch rejection", async () => {
		const attemptId = "13".repeat(16)
		remoteApi.begin_pairing.mockResolvedValue({
			attempt: {
				attemptId,
				role: "inviter",
				state: { phase: "awaitingJoiner" },
				expiresAtUnixMs: Date.now() + 120_000,
			},
			invitation: `ingot-pair:v1;id=${attemptId};secret=${"56".repeat(32)};peer=${PEER_A}`,
		})
		remoteApi.cancel_pairing.mockResolvedValue({
			attemptId,
			role: "inviter",
			state: { phase: "cancelled" },
			expiresAtUnixMs: Date.now() + 120_000,
		})
		remoteApi.reject_pairing_mismatch.mockResolvedValue({
			attemptId,
			role: "inviter",
			state: { phase: "failed", reason: "SAS mismatch" },
			expiresAtUnixMs: Date.now() + 120_000,
		})

		const user = userEvent.setup()
		renderPage()

		await user.click(await screen.findByRole("button", { name: "Create Invitation" }))
		await user.click(await screen.findByRole("button", { name: "Close invitation" }))
		expect(remoteApi.cancel_pairing).toHaveBeenCalledWith(attemptId)
		expect(await screen.findByText("Pairing was cancelled.")).toBeTruthy()

		// Now test SAS mismatch rejection
		await user.click(screen.getByRole("button", { name: "Create Invitation" }))
		await act(async () => {
			for (const listener of eventListeners) {
				listener({
					attemptId,
					role: "inviter",
					state: {
						phase: "comparing",
						peerId: PEER_B,
						sasCode: "999111",
						localConfirmed: false,
						peerConfirmed: false,
					},
					expiresAtUnixMs: Date.now() + 120_000,
				})
			}
		})
		await user.click(await screen.findByRole("button", { name: "Codes Don't Match" }))
		expect(remoteApi.reject_pairing_mismatch).toHaveBeenCalledWith(attemptId)
		expect(await screen.findByText("Pairing failed: SAS mismatch")).toBeTruthy()
	})

	it("manages per-server grants, revokes peers with confirmation, and surfaces storage errors", async () => {
		const peerEntry: RemotePairedPeer = {
			peerId: PEER_B,
			displayName: "Phone",
			pairedAtUnixMs: 1_700_000_000_000,
			lastContactUnixMs: 1_700_000_500_000,
			grants: [],
			lastKnownAddresses: [],
			manualAddresses: [],
		}
		const initialPeers: RemoteTrustSummary = {
			grantRevision: "4",
			localPeerId: PEER_A,
			peers: [peerEntry],
			pendingPairing: null,
		}
		remoteApi.list_peers.mockResolvedValue(initialPeers)
		remoteApi.set_grant.mockResolvedValue({
			...initialPeers,
			grantRevision: "5",
			peers: [
				{
					...peerEntry,
					grants: [{ serverId: "srv-alpha", level: "admin" }],
				},
			],
		})

		const user = userEvent.setup()
		renderPage()

		expect(await screen.findByText(/Admin access exposes live console output/)).toBeTruthy()
		expect(await screen.findByText("Policy revision #4")).toBeTruthy()

		const trigger = screen.getByRole("combobox", {
			name: "Access level for Survival Alpha on Phone",
		})
		await user.click(trigger)
		const adminOption = await screen.findByRole("option", { name: "Admin" })
		await user.click(adminOption)

		await waitFor(() => {
			expect(remoteApi.set_grant).toHaveBeenCalledWith(PEER_B, "srv-alpha", "admin")
		})
		expect(await screen.findByText("Policy revision #5")).toBeTruthy()

		// Inject storage failure on revoke
		remoteApi.revoke_peer.mockRejectedValueOnce({
			kind: "storageFailure",
			message: "Inbound access halted because revocation marker could not be saved.",
		})
		remoteApi.get_remote_settings.mockResolvedValue({
			...BASE_SETTINGS,
			hostState: {
				status: "unavailable",
				reason: { code: "inboundAccessHalted" },
			},
			hostEnabled: false,
		})

		await user.click(screen.getByRole("button", { name: "Revoke" }))
		const dialog = await screen.findByRole("dialog")
		await user.click(within(dialog).getByRole("button", { name: "Revoke Device" }))

		expect(remoteApi.revoke_peer).toHaveBeenCalledWith(PEER_B)
		const alerts = await screen.findAllByRole("alert")
		expect(
			alerts.some((el) => {
				return el.textContent?.includes("Inbound access halted")
			}),
		).toBe(true)

		// Succeed revoke on retry
		remoteApi.revoke_peer.mockResolvedValueOnce({
			grantRevision: "6",
			localPeerId: PEER_A,
			peers: [],
			pendingPairing: null,
		})
		fireEvent.click(within(dialog).getByRole("button", { name: "Revoke Device" }))
		expect(await screen.findByText("No paired devices")).toBeTruthy()
	})

	it("hides Scan QR Code on desktop and scans valid Android QR payloads into SAS confirmation", async () => {
		const user = userEvent.setup()
		const desktopView = renderPage()
		await screen.findByLabelText("Paste invitation from another device")
		expect(screen.queryByRole("button", { name: "Scan QR Code" })).toBeNull()
		desktopView.unmount()

		const scannedInvite = `ingot-pair:v1;id=${"14".repeat(16)};secret=${"66".repeat(32)};peer=${PEER_B};addrs=127.0.0.1:41004`
		const attemptId = "14".repeat(16)
		remoteApi.join_pairing.mockResolvedValue({
			attemptId,
			role: "joiner",
			state: {
				phase: "comparing",
				peerId: PEER_B,
				sasCode: "731904",
				localConfirmed: false,
				peerConfirmed: false,
			},
			expiresAtUnixMs: Date.now() + 120_000,
		})

		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			hasQrScanner: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "scanned",
					payload: scannedInvite,
				})
			},
		})

		renderPage()
		const scanButton = await screen.findByRole("button", { name: "Scan QR Code" })
		await user.click(scanButton)

		expect(remoteApi.join_pairing).toHaveBeenCalledTimes(1)
		expect(remoteApi.join_pairing).toHaveBeenCalledWith(scannedInvite)
		expect((await screen.findByTestId("pairing-sas-code")).textContent).toBe("731904")
	})

	it("rejects invalid scanned QR payloads without opening URLs or calling join_pairing", async () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => {
			return null
		})
		const payloads = ["https://evil.example/pair", "garbage-qr-payload"]
		let index = 0

		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			hasQrScanner: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				const payload = payloads[index] ?? "garbage"
				index += 1
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "scanned",
					payload,
				})
			},
		})

		const user = userEvent.setup()
		renderPage()

		const scanButton = await screen.findByRole("button", { name: "Scan QR Code" })
		await user.click(scanButton)
		expect(await screen.findByRole("alert")).toBeTruthy()
		expect(openSpy).not.toHaveBeenCalled()
		expect(remoteApi.join_pairing).not.toHaveBeenCalled()

		await user.click(scanButton)
		expect(await screen.findByRole("alert")).toBeTruthy()
		expect(openSpy).not.toHaveBeenCalled()
		expect(remoteApi.join_pairing).not.toHaveBeenCalled()

		const pasteInput = screen.getByLabelText("Paste invitation from another device")
		expect(pasteInput).toHaveProperty("disabled", false)
	})

	it("keeps paste functional when QR scanner is unavailable or cancelled", async () => {
		const validInvite = `ingot-pair:v1;id=${"15".repeat(16)};secret=${"77".repeat(32)};peer=${PEER_B}`
		const attemptId = "15".repeat(16)
		remoteApi.join_pairing.mockResolvedValue({
			attemptId,
			role: "joiner",
			state: {
				phase: "comparing",
				peerId: PEER_B,
				sasCode: "246810",
				localConfirmed: false,
				peerConfirmed: false,
			},
			expiresAtUnixMs: Date.now() + 120_000,
		})

		let nextKind: "unavailable" | "cancelled" = "unavailable"
		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			hasQrScanner: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				if (nextKind === "unavailable") {
					window.__INGOT_ON_QR_SCAN_RESULT__?.({
						requestId,
						kind: "unavailable",
						reason: "Play Services unavailable",
					})
					nextKind = "cancelled"
					return
				}
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "cancelled",
				})
			},
		})

		const user = userEvent.setup()
		renderPage()

		const scanButton = await screen.findByRole("button", { name: "Scan QR Code" })
		await user.click(scanButton)
		expect(await screen.findByText(/Camera QR scanning is unavailable/)).toBeTruthy()
		expect(remoteApi.join_pairing).not.toHaveBeenCalled()

		await user.click(scanButton)
		expect(await screen.findByText(/QR scan cancelled/)).toBeTruthy()
		expect(remoteApi.join_pairing).not.toHaveBeenCalled()

		const pasteInput = screen.getByLabelText("Paste invitation from another device")
		fireEvent.change(pasteInput, { target: { value: validInvite } })
		await user.click(screen.getByRole("button", { name: "Join Pairing" }))
		expect(remoteApi.join_pairing).toHaveBeenCalledWith(validInvite)
		expect((await screen.findByTestId("pairing-sas-code")).textContent).toBe("246810")
	})

	it("deduplicates duplicate scan callbacks so join_pairing is called once", async () => {
		const validInvite = `ingot-pair:v1;id=${"16".repeat(16)};secret=${"88".repeat(32)};peer=${PEER_B}`
		const attemptId = "16".repeat(16)
		remoteApi.join_pairing.mockResolvedValue({
			attemptId,
			role: "joiner",
			state: {
				phase: "comparing",
				peerId: PEER_B,
				sasCode: "135790",
				localConfirmed: false,
				peerConfirmed: false,
			},
			expiresAtUnixMs: Date.now() + 120_000,
		})

		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			hasQrScanner: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "scanned",
					payload: validInvite,
				})
				window.__INGOT_ON_QR_SCAN_RESULT__?.({
					requestId,
					kind: "scanned",
					payload: validInvite,
				})
			},
		})

		const user = userEvent.setup()
		renderPage()

		await user.click(await screen.findByRole("button", { name: "Scan QR Code" }))
		expect((await screen.findByTestId("pairing-sas-code")).textContent).toBe("135790")
		expect(remoteApi.join_pairing).toHaveBeenCalledTimes(1)
	})

	it("ignores late scan callbacks arriving after unmount during an active scan", async () => {
		let capturedRequestId = ""
		const cancelSpy = vi.fn<(requestId: string) => void>()

		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
			hasQrScanner: () => {
				return true
			},
			scanPairingQrCode: (requestId: string) => {
				capturedRequestId = requestId
			},
			cancelPairingQrScan: cancelSpy,
		})

		const user = userEvent.setup()
		const view = renderPage()

		await user.click(await screen.findByRole("button", { name: "Scan QR Code" }))
		expect(capturedRequestId).not.toBe("")
		expect(screen.getByRole("button", { name: "Scanning..." })).toHaveProperty("disabled", true)

		view.unmount()
		expect(cancelSpy).toHaveBeenCalledWith(capturedRequestId)

		const validInvite = `ingot-pair:v1;id=${"17".repeat(16)};secret=${"99".repeat(32)};peer=${PEER_B}`
		await act(async () => {
			window.__INGOT_ON_QR_SCAN_RESULT__?.({
				requestId: capturedRequestId,
				kind: "scanned",
				payload: validInvite,
			})
		})

		expect(remoteApi.join_pairing).not.toHaveBeenCalled()
	})

	it("renders bounded local audit history with timestamp, peer, server, action, outcome, repeat count, and Load more pagination", async () => {
		remoteApi.list_local_audit
			.mockResolvedValueOnce({
				entries: [
					{
						id: "1",
						timestampUnixMs: 1_700_000_002_000,
						lastSeenUnixMs: 1_700_000_002_000,
						peerId: PEER_A,
						serverId: "srv-1",
						operationId: null,
						actionCategory: "start",
						outcome: "denied",
						repeatCount: 3,
					},
				],
				nextCursor: "v1:1",
				totalRetained: 2,
			})
			.mockResolvedValueOnce({
				entries: [
					{
						id: "2",
						timestampUnixMs: 1_700_000_001_000,
						lastSeenUnixMs: 1_700_000_001_000,
						peerId: PEER_B,
						serverId: "srv-2",
						operationId: "op-2",
						actionCategory: "restart",
						outcome: "partial",
						repeatCount: 1,
					},
					{
						id: "3",
						timestampUnixMs: 1_700_000_000_500,
						lastSeenUnixMs: 1_700_000_000_500,
						peerId: PEER_B,
						serverId: "srv-2",
						operationId: "op-3",
						actionCategory: "sleep",
						outcome: "succeeded",
						repeatCount: 1,
					},
				],
				nextCursor: null,
				totalRetained: 3,
			})

		const user = userEvent.setup()
		renderPage()

		expect(await screen.findByText("Audit History")).toBeTruthy()
		await user.click(screen.getByRole("button", { name: "Show" }))
		expect(await screen.findByText("Start")).toBeTruthy()
		expect(screen.getByText("Denied")).toBeTruthy()
		expect(screen.getByText("srv-1")).toBeTruthy()
		expect(screen.getByText("3×")).toBeTruthy()

		const loadMoreButton = screen.getByRole("button", { name: "Load more" })
		await user.click(loadMoreButton)

		expect(remoteApi.list_local_audit).toHaveBeenNthCalledWith(1, null, 50)
		expect(remoteApi.list_local_audit).toHaveBeenNthCalledWith(2, "v1:1", 50)
		expect(await screen.findByText("Restart")).toBeTruthy()
		expect(screen.getByText("Partial")).toBeTruthy()
		expect(screen.getByText("Sleep")).toBeTruthy()
		expect(screen.getByText("Succeeded")).toBeTruthy()
		expect(screen.getAllByText("srv-2").length).toBe(2)
		expect(screen.queryByRole("button", { name: "Load more" })).toBeNull()
	})

	it("requires consent before using public relays without a custom URL", async () => {
		const available: RemoteSettings = {
			...BASE_SETTINGS,
			internetSupported: true,
			publicInternetSupported: true,
			internetGatedReason: null,
		}
		remoteApi.get_remote_settings.mockResolvedValue(available)
		remoteApi.set_connectivity.mockResolvedValue({ ...available, requestedMode: "internet" })
		const user = userEvent.setup()
		renderPage()
		const internet = await screen.findByRole("button", { name: "Internet" })
		await waitFor(() => {
			expect(internet).toHaveProperty("disabled", false)
		})
		await user.click(internet)
		expect(
			await screen.findByText(/uses Ingot's default relay \(https:\/\/relay\.0dean\.me\)/i),
		).toBeTruthy()
		expect(remoteApi.set_connectivity).not.toHaveBeenCalled()
		const internetButtons = screen.getAllByRole("button", { name: "Internet" })
		const confirmInternet = internetButtons[internetButtons.length - 1]
		if (!confirmInternet) {
			throw new Error("Expected Internet confirmation button")
		}
		expect(confirmInternet).toHaveProperty("disabled", true)
		await user.click(
			screen.getByRole("checkbox", { name: /relay server can observe connection metadata/ }),
		)
		expect(confirmInternet).toHaveProperty("disabled", false)
		await user.click(confirmInternet)
		expect(remoteApi.set_connectivity).toHaveBeenCalledWith("internet")
		expect(remoteApi.set_custom_relay).not.toHaveBeenCalled()
		expect(
			await screen.findByText(/using Ingot's default relay \(https:\/\/relay\.0dean\.me\)/i),
		).toBeTruthy()
	})
	it("configures a custom HTTPS relay, requires third-party metadata consent before Internet mode, clears to LAN only, and surfaces redacted validation errors", async () => {
		const savedRelaySettings: RemoteSettings = {
			...BASE_SETTINGS,
			customRelayUrl: "https://relay.example.com/",
			relayPolicy: "disabled",
			internetSupported: true,
			publicInternetSupported: false,
			internetGatedReason: null,
		}
		const internetSettings: RemoteSettings = {
			...savedRelaySettings,
			requestedMode: "internet",
			effectiveMode: "internet",
			relayPolicy: "customOnly",
		}
		const clearedSettings: RemoteSettings = {
			...BASE_SETTINGS,
			requestedMode: "lanOnly",
			effectiveMode: "lanOnly",
		}

		remoteApi.set_custom_relay
			.mockRejectedValueOnce({
				kind: "invalidInput",
				message: "custom relay URL must not contain embedded credentials",
			})
			.mockResolvedValueOnce(savedRelaySettings)
		remoteApi.set_connectivity.mockResolvedValueOnce(internetSettings)
		remoteApi.clear_custom_relay.mockResolvedValueOnce(clearedSettings)

		const user = userEvent.setup()
		renderPage()

		await user.click(
			await screen.findByRole("button", { name: "Network details, custom relay & device ID" }),
		)
		const relayInput = await screen.findByLabelText("Custom HTTPS relay URL")
		const saveButton = screen.getByRole("button", { name: "Save Relay" })

		// 1. Credential-bearing URL error is shown without echoing credentials.
		await user.type(relayInput, "https://user:secret@relay.example.com")
		await user.click(saveButton)
		expect(remoteApi.set_custom_relay).toHaveBeenCalledWith("https://user:secret@relay.example.com")
		const alert = await screen.findByRole("alert")
		expect(alert.textContent).toContain("embedded credentials")
		expect(alert.textContent).not.toContain("user")
		expect(alert.textContent).not.toContain("secret")

		// 2. Valid custom HTTPS relay unlocks Internet mode while keeping public relays gated
		//    and requiring explicit third-party metadata consent.
		await user.clear(relayInput)
		await user.type(relayInput, "https://relay.example.com")
		await user.click(saveButton)
		expect(remoteApi.set_custom_relay).toHaveBeenLastCalledWith("https://relay.example.com")
		expect(
			await screen.findByText(/Saved custom relay https:\/\/relay\.example\.com\//),
		).toBeTruthy()
		expect(screen.getByText("Public relays gated")).toBeTruthy()

		const internetButton = screen.getByRole("button", { name: "Internet" })
		expect(internetButton).toHaveProperty("disabled", false)
		await user.click(internetButton)
		expect(await screen.findByText(/Third-party metadata notice:/)).toBeTruthy()
		expect(remoteApi.set_connectivity).not.toHaveBeenCalled()

		const internetButtons = screen.getAllByRole("button", { name: "Internet" })
		const confirmInternetButton = internetButtons[internetButtons.length - 1]
		if (!confirmInternetButton) {
			throw new Error("Expected Internet confirmation button")
		}
		expect(confirmInternetButton).toHaveProperty("disabled", true)

		const consentCheckbox = screen.getByRole("checkbox", {
			name: /relay server can observe connection metadata/,
		})
		await user.click(consentCheckbox)
		expect(confirmInternetButton).toHaveProperty("disabled", false)

		await user.click(confirmInternetButton)
		expect(remoteApi.set_connectivity).toHaveBeenCalledWith("internet")
		expect(
			await screen.findByText(/Custom-only relay active: https:\/\/relay\.example\.com\//),
		).toBeTruthy()

		// 3. Clearing custom relay falls back to LAN only.
		const clearButton = screen.getByRole("button", { name: "Clear Relay" })
		await user.click(clearButton)
		expect(remoteApi.clear_custom_relay).toHaveBeenCalledTimes(1)
		expect(await screen.findByText(/Internet mode is currently unavailable/)).toBeTruthy()
		expect(screen.getByRole("button", { name: "Internet" })).toHaveProperty("disabled", true)
	})

	it("F1: renders unresolved uncertain operations warning, confirms reconciliation outcomes, and refreshes audit & unresolved queries", async () => {
		const opOne: RemoteUnresolvedOperation = {
			peerId: PEER_B,
			operationId: "op-uncertain-1",
			serverId: "srv-alpha",
			actionCategory: "start",
			status: { kind: "uncertain" },
			outcomeDetail: null,
			issuedAtUnixMs: 1_700_000_000_000,
			createdAtUnixMs: 1_700_000_000_000,
			expiresAtUnixMs: 1_700_000_060_000,
			updatedAtUnixMs: 1_700_000_010_000,
		}
		const opTwo: RemoteUnresolvedOperation = {
			peerId: PEER_B,
			operationId: "op-uncertain-2",
			serverId: "srv-alpha",
			actionCategory: "restart",
			status: { kind: "uncertain" },
			outcomeDetail: null,
			issuedAtUnixMs: 1_700_000_005_000,
			createdAtUnixMs: 1_700_000_005_000,
			expiresAtUnixMs: 1_700_000_065_000,
			updatedAtUnixMs: 1_700_000_015_000,
		}

		remoteApi.list_unresolved_operations
			.mockResolvedValueOnce([opOne, opTwo])
			.mockResolvedValueOnce([opTwo])
			.mockResolvedValueOnce([])

		remoteApi.reconcile_unresolved_operation
			.mockResolvedValueOnce({
				...opOne,
				status: { kind: "succeeded" },
			})
			.mockResolvedValueOnce({
				...opTwo,
				status: { kind: "failed", reason: "timeout" },
			})

		const user = userEvent.setup()
		renderPage()

		expect(
			await screen.findByText(
				"Inbound remote mutations are blocked until each uncertain operation below is inspected locally and confirmed.",
			),
		).toBeTruthy()
		expect(screen.getByText("op-uncertain-1")).toBeTruthy()
		expect(screen.getByText("op-uncertain-2")).toBeTruthy()

		// 1. Reconcile op-uncertain-1 as confirmedSucceeded via explicit confirmation dialog.
		const outcomeTrigger1 = screen.getByRole("combobox", {
			name: "Local outcome for operation op-uncertain-1",
		})
		await user.click(outcomeTrigger1)
		await user.click(await screen.findByRole("option", { name: "Confirmed succeeded" }))
		expect(remoteApi.reconcile_unresolved_operation).not.toHaveBeenCalled()

		const reviewButtons = screen.getAllByRole("button", { name: "Review & confirm" })
		const firstReviewButton = reviewButtons[0]
		if (!firstReviewButton) {
			throw new Error("Expected Review & confirm button for op-uncertain-1")
		}
		await user.click(firstReviewButton)

		const confirmDialog = await screen.findByRole("dialog")
		expect(within(confirmDialog).getByText("Confirm local operation outcome")).toBeTruthy()
		expect(within(confirmDialog).getByText("op-uncertain-1")).toBeTruthy()
		await user.click(within(confirmDialog).getByRole("button", { name: "Confirm outcome" }))

		await waitFor(() => {
			expect(remoteApi.reconcile_unresolved_operation).toHaveBeenNthCalledWith(
				1,
				PEER_B,
				"op-uncertain-1",
				{ kind: "confirmedSucceeded" },
			)
		})
		await waitFor(() => {
			expect(remoteApi.list_local_audit).toHaveBeenCalledTimes(2)
			expect(remoteApi.list_unresolved_operations).toHaveBeenCalledTimes(2)
		})

		// 2. Reconcile op-uncertain-2 as confirmedFailed with failure kind "timeout".
		const outcomeTrigger2 = screen.getByRole("combobox", {
			name: "Local outcome for operation op-uncertain-2",
		})
		await user.click(outcomeTrigger2)
		await user.click(await screen.findByRole("option", { name: "Confirmed failed" }))

		const failureTrigger2 = await screen.findByRole("combobox", {
			name: "Failure reason for operation op-uncertain-2",
		})
		await user.click(failureTrigger2)
		await user.click(await screen.findByRole("option", { name: "Timed out" }))
		expect(remoteApi.reconcile_unresolved_operation).toHaveBeenCalledTimes(1)

		await user.click(screen.getByRole("button", { name: "Review & confirm" }))
		const secondDialog = await screen.findByRole("dialog")
		await user.click(within(secondDialog).getByRole("button", { name: "Confirm outcome" }))

		await waitFor(() => {
			expect(remoteApi.reconcile_unresolved_operation).toHaveBeenNthCalledWith(
				2,
				PEER_B,
				"op-uncertain-2",
				{ kind: "confirmedFailed", reason: "timeout" },
			)
		})
		await waitFor(() => {
			expect(remoteApi.list_local_audit).toHaveBeenCalledTimes(3)
			expect(remoteApi.list_unresolved_operations).toHaveBeenCalledTimes(3)
		})
		await waitFor(() => {
			expect(screen.queryByText("op-uncertain-2")).toBeNull()
			expect(
				screen.queryByText(
					"Inbound remote mutations are blocked until each uncertain operation below is inspected locally and confirmed.",
				),
			).toBeNull()
		})
	})

	it("F2: renders joiner retry acknowledgement in pendingAck, surfaces retry errors, and shows inviter waiting guidance", async () => {
		const joinerAttemptId = "21".repeat(16)
		const inviterAttemptId = "22".repeat(16)

		remoteApi.join_pairing.mockResolvedValue({
			attemptId: joinerAttemptId,
			role: "joiner",
			state: {
				phase: "pendingAck",
				peerId: PEER_B,
				sasCode: "551122",
			},
			expiresAtUnixMs: Date.now() + 120_000,
		})
		remoteApi.complete_pending_pairing
			.mockRejectedValueOnce({
				kind: "providerUnavailable",
				message: "Peer unreachable during final ack.",
			})
			.mockResolvedValueOnce({
				attemptId: joinerAttemptId,
				role: "joiner",
				state: {
					phase: "paired",
					peerId: PEER_B,
				},
				expiresAtUnixMs: Date.now() + 120_000,
			})

		const user = userEvent.setup()
		renderPage()

		// Joiner flow: enters pendingAck and shows Retry acknowledgement.
		const invite = `ingot-pair:v1;id=${joinerAttemptId};secret=${"33".repeat(32)};peer=${PEER_B};addrs=127.0.0.1:41005`
		const input = await screen.findByLabelText("Paste invitation from another device")
		fireEvent.change(input, { target: { value: invite } })
		await user.click(screen.getByRole("button", { name: "Join Pairing" }))

		const retryButton = await screen.findByRole("button", { name: "Retry acknowledgement" })
		await user.click(retryButton)
		expect(remoteApi.complete_pending_pairing).toHaveBeenNthCalledWith(1, joinerAttemptId)
		expect((await screen.findByRole("alert")).textContent).toContain(
			"Peer unreachable during final ack.",
		)

		// Succeeds on second retry and transitions to paired.
		await user.click(screen.getByRole("button", { name: "Retry acknowledgement" }))
		expect(remoteApi.complete_pending_pairing).toHaveBeenNthCalledWith(2, joinerAttemptId)
		expect(await screen.findByText(/Paired with/)).toBeTruthy()

		// Inviter flow: entering pendingAck shows waiting guidance without Retry acknowledgement button.
		remoteApi.begin_pairing.mockResolvedValue({
			attempt: {
				attemptId: inviterAttemptId,
				role: "inviter",
				state: { phase: "awaitingJoiner" },
				expiresAtUnixMs: Date.now() + 120_000,
			},
			invitation: `ingot-pair:v1;id=${inviterAttemptId};secret=${"44".repeat(32)};peer=${PEER_A}`,
		})
		await user.click(screen.getByRole("button", { name: "Create Invitation" }))
		await act(async () => {
			for (const listener of eventListeners) {
				listener({
					attemptId: inviterAttemptId,
					role: "inviter",
					state: {
						phase: "pendingAck",
						peerId: PEER_B,
						sasCode: "778899",
					},
					expiresAtUnixMs: Date.now() + 120_000,
				})
			}
		})

		expect(
			await screen.findByText(
				"Verification succeeded. Waiting for the joining device to retry the final acknowledgement.",
			),
		).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Retry acknowledgement" })).toBeNull()
	})

	it("F3: displays lastKnownAddresses & manualAddresses, validates/saves/clears recovery addresses, and surfaces invalid address errors", async () => {
		const initialPeer: RemotePairedPeer = {
			peerId: PEER_B,
			displayName: "Home Host",
			pairedAtUnixMs: 1_700_000_000_000,
			lastContactUnixMs: 1_700_000_500_000,
			grants: [],
			lastKnownAddresses: ["192.168.1.25:41937"],
			manualAddresses: [],
		}
		const updatedPeer: RemotePairedPeer = {
			...initialPeer,
			manualAddresses: ["192.168.1.50:41937", "[fd00::1]:41937"],
		}
		const clearedPeer: RemotePairedPeer = {
			...initialPeer,
			manualAddresses: [],
		}

		remoteApi.list_peers.mockResolvedValue({
			grantRevision: "4",
			localPeerId: PEER_A,
			peers: [initialPeer],
			pendingPairing: null,
		})
		remoteApi.set_peer_addresses
			.mockRejectedValueOnce({
				kind: "invalidInput",
				message: "Address 0.0.0.0:41937 is not a valid peer recovery endpoint.",
			})
			.mockResolvedValueOnce(updatedPeer)
			.mockResolvedValueOnce(clearedPeer)

		const user = userEvent.setup()
		renderPage()

		await user.click(await screen.findByRole("button", { name: "Fallback & known addresses" }))
		expect(await screen.findByText("192.168.1.25:41937")).toBeTruthy()
		expect(screen.getByText("None configured")).toBeTruthy()

		const editor = screen.getByLabelText("Recovery addresses for Home Host")
		const saveButton = screen.getByRole("button", { name: "Save addresses" })

		// 1. Whitespace-only input is rejected client-side without calling RPC.
		await user.type(editor, "   ")
		await user.click(saveButton)
		expect(remoteApi.set_peer_addresses).not.toHaveBeenCalled()
		expect((await screen.findByRole("alert")).textContent).toContain("valid host:port entries")

		// 2. Backend validation error is surfaced cleanly.
		await user.clear(editor)
		await user.type(editor, "0.0.0.0:41937")
		await user.click(saveButton)
		expect(remoteApi.set_peer_addresses).toHaveBeenNthCalledWith(1, PEER_B, ["0.0.0.0:41937"])
		expect((await screen.findByRole("alert")).textContent).toContain(
			"not a valid peer recovery endpoint",
		)

		// 3. Save comma/newline-separated IPv4 + IPv6 recovery addresses.
		await user.clear(editor)
		fireEvent.change(editor, { target: { value: "192.168.1.50:41937\n[fd00::1]:41937" } })
		remoteApi.list_peers.mockResolvedValueOnce({
			grantRevision: "4",
			localPeerId: PEER_A,
			peers: [updatedPeer],
			pendingPairing: null,
		})
		await user.click(saveButton)
		expect(remoteApi.set_peer_addresses).toHaveBeenNthCalledWith(2, PEER_B, [
			"192.168.1.50:41937",
			"[fd00::1]:41937",
		])
		expect(await screen.findByText("[fd00::1]:41937")).toBeTruthy()

		// 4. Clear recovery addresses back to [].
		remoteApi.list_peers.mockResolvedValueOnce({
			grantRevision: "4",
			localPeerId: PEER_A,
			peers: [clearedPeer],
			pendingPairing: null,
		})
		await user.click(screen.getByRole("button", { name: "Clear" }))
		expect(remoteApi.set_peer_addresses).toHaveBeenNthCalledWith(3, PEER_B, [])
		expect(await screen.findByText("None configured")).toBeTruthy()
	})

	it("F4: renders loopbackOnly warning, localInterfaces discovery & listen addresses, and gated hosting/internet notices", async () => {
		const user = userEvent.setup()
		remoteApi.get_remote_settings.mockResolvedValueOnce({
			...BASE_SETTINGS,
			hostState: { status: "listening" },
			hostEnabled: true,
			effectiveMode: "lanOnly",
			lanScope: "loopbackOnly",
			lanDiscoveryActive: false,
			localListenAddresses: ["127.0.0.1:41937"],
			hostingSupported: false,
			localPeerId: PEER_A,
		})

		const loopbackView = renderPage()
		await user.click(
			await screen.findByRole("button", { name: "Network details, custom relay & device ID" }),
		)
		expect(await screen.findByText("Loopback only (same device)")).toBeTruthy()
		expect(
			screen.getByText(
				"LAN mode is currently restricted to same-device loopback only and cannot connect across separate physical devices.",
			),
		).toBeTruthy()
		expect(screen.getByText(/Inbound remote hosting is unavailable on this platform/)).toBeTruthy()
		expect(screen.getByText("Public relays gated")).toBeTruthy()
		expect(screen.getByRole("button", { name: "Internet" })).toHaveProperty("disabled", true)
		loopbackView.unmount()

		remoteApi.get_remote_settings.mockResolvedValueOnce({
			...BASE_SETTINGS,
			hostState: { status: "listening" },
			hostEnabled: true,
			effectiveMode: "lanOnly",
			lanScope: "localInterfaces",
			lanDiscoveryActive: true,
			localListenAddresses: ["192.168.1.10:41937", "[fd00::10]:41937"],
			localPeerId: PEER_A,
		})

		renderPage()
		await user.click(
			await screen.findByRole("button", { name: "Network details, custom relay & device ID" }),
		)
		expect(await screen.findByText("Local network (LAN interfaces)")).toBeTruthy()
		expect(screen.getByText("LAN discovery active")).toBeTruthy()
		expect(screen.getByText("192.168.1.10:41937")).toBeTruthy()
		expect(screen.getByText("[fd00::10]:41937")).toBeTruthy()
		expect(screen.getByText("Public relays gated")).toBeTruthy()
	})
})
