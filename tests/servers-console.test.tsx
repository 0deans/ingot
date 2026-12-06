import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import ServerConsole from "@/features/servers/components/ServerConsole"

const { getLogs, sendCommand } = vi.hoisted(() => {
	return {
		getLogs: vi.fn<(serverId: string) => Promise<string[]>>(),
		sendCommand: vi.fn<(serverId: string, command: string) => Promise<null>>(),
	}
})

vi.mock("@/shared/api/rpc", () => {
	return { rpc: { servers: { get_server_logs: getLogs, send_server_command: sendCommand } } }
})

const renderConsole = ({ serverId, running }: { serverId: string; running: boolean }) => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	const view = render(
		<QueryClientProvider client={client}>
			<ServerConsole serverId={serverId} running={running} />
		</QueryClientProvider>,
	)

	return {
		showServer: (id: string, isRunning: boolean) => {
			view.rerender(
				<QueryClientProvider client={client}>
					<ServerConsole serverId={id} running={isRunning} />
				</QueryClientProvider>,
			)
		},
	}
}

beforeEach(() => {
	getLogs.mockReset().mockResolvedValue(["Starting", "Ready"])
	sendCommand.mockReset().mockResolvedValue(null)
})

describe("managed server console", () => {
	it("loads bounded, literal session output and preserves repeated lines", async () => {
		const lines = Array.from({ length: 1000 }, () => {
			return "<ready>"
		})
		getLogs.mockResolvedValueOnce(["Dropped from display", ...lines])
		renderConsole({ serverId: "alpha", running: false })

		const output = screen.getByRole("region", { name: "Session output" })
		await waitFor(() => {
			expect(output.textContent?.split("\n")).toEqual(lines)
		})
		expect(output.querySelector("ready")).toBeNull()
	})

	it("reports a log failure and retries on demand", async () => {
		getLogs.mockRejectedValueOnce(new Error("Unable to read the session"))
		renderConsole({ serverId: "alpha", running: false })
		const user = userEvent.setup()

		expect((await screen.findByRole("alert")).textContent).toBe("Unable to read the session")
		await user.click(screen.getByRole("button", { name: "Retry" }))

		await waitFor(() => {
			expect(screen.getByRole("region", { name: "Session output" }).textContent).toBe(
				"Starting\nReady",
			)
		})
	})

	it("locks pending submission and preserves a rejected command for retry", async () => {
		const activeSubmission = Promise.withResolvers<null>()
		sendCommand.mockReturnValueOnce(activeSubmission.promise)
		renderConsole({ serverId: "alpha", running: true })
		const user = userEvent.setup()

		const input = screen.getByRole("textbox", { name: "Server command" })
		const submit = screen.getByRole("button", { name: "Send command" })
		await user.type(input, "  list  ")
		await user.click(submit)

		const form = submit.closest("form")
		if (!form) {
			throw new Error("The command button must be inside the command form")
		}
		fireEvent.submit(form)
		expect(sendCommand).toHaveBeenCalledTimes(1)
		expect(sendCommand).toHaveBeenCalledWith("alpha", "list")

		activeSubmission.reject(new Error("Command channel unavailable"))
		expect((await screen.findByRole("alert")).textContent).toBe("Command channel unavailable")
		expect(input).toHaveProperty("value", "  list  ")

		await user.click(submit)
		await waitFor(() => {
			expect(input).toHaveProperty("value", "")
		})
		expect(sendCommand).toHaveBeenCalledTimes(2)
	})

	it("clears command state on server changes and disables input for a stopped server", async () => {
		const { showServer } = renderConsole({ serverId: "alpha", running: true })
		const user = userEvent.setup()

		await user.type(screen.getByRole("textbox", { name: "Server command" }), "list")
		showServer("beta", false)

		const input = screen.getByRole("textbox", { name: "Server command" })
		expect(input).toHaveProperty("value", "")
		expect(input).toHaveProperty("disabled", true)
		expect(screen.getByRole("button", { name: "Send command" })).toHaveProperty("disabled", true)
		expect(sendCommand).not.toHaveBeenCalled()
	})
})
