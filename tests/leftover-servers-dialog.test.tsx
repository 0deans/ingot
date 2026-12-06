import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { LeftoverServer } from "@/bindings"
import LeftoverServersDialog from "@/features/servers/components/LeftoverServersDialog"
import { appKeys } from "@/features/shell/api/appApi"

const appRpc = vi.hoisted(() => {
	return {
		get_leftover_servers: vi.fn<() => Promise<LeftoverServer[]>>(),
		stop_leftover_server: vi.fn<(serverId: string) => Promise<null>>(),
	}
})

vi.mock("@/shared/api/rpc", () => {
	return { rpc: { app: appRpc } }
})

vi.mock("@/shared/lib/tauriCommands", () => {
	return {
		isTauriRuntime: () => {
			return true
		},
	}
})

const previousProcess: LeftoverServer = {
	serverId: "managed-server",
	name: "Survival",
	pid: 9191,
	startedAt: 1_780_123_000,
}

const replacementProcess: LeftoverServer = {
	...previousProcess,
	pid: 9292,
	startedAt: 1_780_124_000,
}

const renderRecovery = () => {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	})
	render(
		<QueryClientProvider client={queryClient}>
			<LeftoverServersDialog />
		</QueryClientProvider>,
	)

	return queryClient
}

beforeEach(() => {
	appRpc.get_leftover_servers.mockReset().mockResolvedValue([previousProcess])
	appRpc.stop_leftover_server.mockReset().mockResolvedValue(null)
})

describe("leftover server recovery", () => {
	it("offers to leave the process running and reopens only for a new process", async () => {
		const queryClient = renderRecovery()
		const user = userEvent.setup()

		expect(await screen.findByRole("dialog")).toBeTruthy()
		expect(screen.getByText(/running since/i)).toBeTruthy()
		await user.click(screen.getByRole("button", { name: "Leave running" }))
		expect(screen.queryByRole("dialog")).toBeNull()

		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: appKeys.leftoverServers() })
		})
		expect(screen.queryByRole("dialog")).toBeNull()

		appRpc.get_leftover_servers.mockResolvedValue([replacementProcess])
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: appKeys.leftoverServers() })
		})
		expect(await screen.findByRole("dialog")).toBeTruthy()
		expect(appRpc.stop_leftover_server).not.toHaveBeenCalled()
	})

	it("requires explicit confirmation and blocks duplicate submissions while terminating", async () => {
		const termination = Promise.withResolvers<null>()
		appRpc.stop_leftover_server.mockReturnValue(termination.promise)
		renderRecovery()
		const user = userEvent.setup()

		await user.click(await screen.findByRole("button", { name: "Stop Survival" }))
		expect(screen.getByText(/unsaved world changes may be lost/i)).toBeTruthy()
		expect(appRpc.stop_leftover_server).not.toHaveBeenCalled()

		const confirm = screen.getByRole("button", { name: "Stop server" })
		await user.click(confirm)
		fireEvent.click(confirm)
		fireEvent.keyDown(document, { key: "Escape" })

		expect(await screen.findByRole("button", { name: "Stopping…" })).toHaveProperty(
			"disabled",
			true,
		)
		expect(appRpc.stop_leftover_server).toHaveBeenCalledExactlyOnceWith("managed-server")

		appRpc.get_leftover_servers.mockResolvedValue([])
		await act(async () => {
			termination.resolve(null)
			await termination.promise
		})
		expect(await screen.findByRole("status")).toHaveProperty(
			"textContent",
			"The selected servers have stopped.",
		)
		await user.click(screen.getByRole("button", { name: "Done" }))
		expect(screen.queryByRole("dialog")).toBeNull()
	})

	it("does not terminate a replacement process using an earlier confirmation", async () => {
		renderRecovery()
		const user = userEvent.setup()

		await user.click(await screen.findByRole("button", { name: "Stop Survival" }))
		appRpc.get_leftover_servers.mockResolvedValue([replacementProcess])
		await user.click(screen.getByRole("button", { name: "Stop server" }))

		expect(await screen.findByRole("alert")).toHaveProperty(
			"textContent",
			expect.stringContaining("Review the updated list"),
		)
		expect(screen.getByRole("button", { name: "Stop Survival" })).toBeTruthy()
		expect(screen.queryByRole("button", { name: "Stop server" })).toBeNull()
		expect(appRpc.stop_leftover_server).not.toHaveBeenCalled()
	})

	it("shows a termination failure and keeps the server available for retry", async () => {
		appRpc.stop_leftover_server.mockRejectedValueOnce(new Error("Access denied"))
		renderRecovery()
		const user = userEvent.setup()

		await user.click(await screen.findByRole("button", { name: "Stop Survival" }))
		await user.click(screen.getByRole("button", { name: "Stop server" }))

		expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Access denied")
		await waitFor(() => {
			expect(screen.getByRole("button", { name: "Stop server" })).toHaveProperty("disabled", false)
		})
		expect(screen.getByText("Survival")).toBeTruthy()
	})
})
