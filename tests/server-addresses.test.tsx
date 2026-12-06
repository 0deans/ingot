import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, test, vi } from "vitest"
import type { PlayitTunnelStatus } from "@/bindings"
import ServerConnectionAddresses from "@/features/servers/components/ServerConnectionAddresses"
import ServerTunnelSharing from "@/features/servers/components/ServerTunnelSharing"
import { rpc } from "@/shared/api/rpc"

vi.mock("@/shared/api/rpc", () => {
	return {
		rpc: {
			servers: {
				metrics: {
					get_lan_endpoints: vi.fn(async () => {
						return [
							{ interfaceName: "Wi-Fi", host: "192.168.1.5" },
							{ interfaceName: "Ethernet", host: "10.0.0.8" },
							{ interfaceName: "Ethernet", host: "fd12::8" },
						]
					}),
				},
				tunnel: {
					get_playit_status: vi.fn<() => Promise<PlayitTunnelStatus>>(),
					start_playit_tunnel: vi.fn<(key: string | null) => Promise<PlayitTunnelStatus>>(),
					stop_playit_tunnel: vi.fn<() => Promise<null>>(),
				},
			},
		},
	}
})

test("starts a Playit tunnel, copies its public address, and stops it", async () => {
	const stopped: PlayitTunnelStatus = {
		isRunning: false,
		status: "stopped",
		publicAddress: null,
		claimUrl: null,
		pingMs: null,
		message: null,
	}
	const connected: PlayitTunnelStatus = {
		...stopped,
		isRunning: true,
		status: "connected",
		publicAddress: "example.playit.gg:25565",
	}
	const api = vi.mocked(rpc.servers.tunnel)
	api.get_playit_status.mockResolvedValue(stopped)
	api.start_playit_tunnel.mockImplementation(async () => {
		api.get_playit_status.mockResolvedValue(connected)
		return connected
	})
	api.stop_playit_tunnel.mockImplementation(async () => {
		api.get_playit_status.mockResolvedValue(stopped)
		return null
	})
	const user = userEvent.setup()
	render(
		<QueryClientProvider client={new QueryClient()}>
			<ServerTunnelSharing server={{ port: 25566, playitSecretKey: null }} />
		</QueryClientProvider>,
	)

	await screen.findByText("Use Playit to share the server outside your local network.")
	await user.click(screen.getByRole("button", { name: "Start tunnel" }))
	await user.click(
		await screen.findByRole("button", { name: "Copy address example.playit.gg:25565" }),
	)
	expect(await navigator.clipboard.readText()).toBe("example.playit.gg:25565")
	expect(screen.getByText(/local port \(25566\)/)).toBeTruthy()
	await user.click(screen.getByRole("button", { name: "Stop tunnel" }))
	await screen.findByText("Use Playit to share the server outside your local network.")
	expect(screen.queryByRole("button", { name: /Copy address example/ })).toBeNull()
})

test("copies the chosen endpoint and uses the correct ports for each server listener", async () => {
	const user = userEvent.setup()
	const client = new QueryClient()
	const heading = <h2>Connect</h2>
	const view = render(
		<QueryClientProvider client={client}>
			<ServerConnectionAddresses
				heading={heading}
				server={{ port: 25565, core: "vanilla", sleepEnabled: false }}
			/>
		</QueryClientProvider>,
	)

	await user.click(await screen.findByRole("button", { name: "Copy address 10.0.0.8:25565" }))
	expect(await navigator.clipboard.readText()).toBe("10.0.0.8:25565")
	expect(screen.getByRole("button", { name: "Copy address 127.0.0.1:25565" })).toBeTruthy()
	expect(screen.getByRole("button", { name: "Copy address [fd12::8]:25565" })).toBeTruthy()

	vi.mocked(rpc.servers.metrics.get_lan_endpoints).mockResolvedValueOnce([
		{ interfaceName: "Wi-Fi", host: "192.168.1.6" },
	])
	await user.click(screen.getByRole("button", { name: "Refresh network addresses" }))
	expect(await screen.findByRole("button", { name: "Copy address 192.168.1.6:25565" })).toBeTruthy()
	await user.click(screen.getByRole("button", { name: "Refresh network addresses" }))
	await screen.findByRole("button", { name: "Copy address 192.168.1.5:25565" })

	view.rerender(
		<QueryClientProvider client={client}>
			<ServerConnectionAddresses
				heading={heading}
				server={{ port: 19132, core: "bedrock", sleepEnabled: null }}
			/>
		</QueryClientProvider>,
	)
	expect(screen.getByRole("button", { name: "Copy address 192.168.1.5:19132" })).toBeTruthy()
	expect(screen.getByRole("button", { name: "Copy address [fd12::8]:19133" })).toBeTruthy()

	view.rerender(
		<QueryClientProvider client={client}>
			<ServerConnectionAddresses
				heading={heading}
				server={{ port: 25565, core: "vanilla", sleepEnabled: null }}
			/>
		</QueryClientProvider>,
	)
	expect(screen.queryByRole("button", { name: /fd12/ })).toBeNull()
})
