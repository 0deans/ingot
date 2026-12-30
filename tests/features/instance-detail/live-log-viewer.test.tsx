import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { InstanceLogFileContent, InstanceLogFileSummary, InstanceLogLine } from "@/bindings"
import LiveLogViewer from "@/features/instance-detail/components/LiveLogViewer"

const mockStreamState: {
	logs: InstanceLogLine[]
	isRunning: boolean
	isLoading: boolean
	isError: boolean
	error: unknown
	clearLogs: () => void
} = {
	logs: [],
	isRunning: false,
	isLoading: false,
	isError: false,
	error: null,
	clearLogs: vi.fn(),
}

const mockLogFilesState: {
	data: InstanceLogFileSummary[] | undefined
	isLoading: boolean
	isError: boolean
	error: unknown
} = {
	data: [],
	isLoading: false,
	isError: false,
	error: null,
}

const mockFileContentState: {
	data: InstanceLogFileContent | undefined
	isLoading: boolean
	isError: boolean
	error: unknown
} = {
	data: undefined,
	isLoading: false,
	isError: false,
	error: null,
}

vi.mock("@tanstack/react-virtual", () => {
	return {
		useVirtualizer: (opts: { count: number }) => {
			return {
				getTotalSize: () => {
					return opts.count * 22
				},
				getVirtualItems: () => {
					return Array.from({ length: opts.count }, (_, index) => {
						return {
							index,
							key: index,
							start: index * 22,
							size: 22,
						}
					})
				},
				measureElement: () => {},
				measure: () => {},
			}
		},
	}
})

vi.mock("@/features/instance-detail/hooks/useInstanceLogStream", () => {
	return {
		useInstanceLogStream: () => {
			return mockStreamState
		},
	}
})

vi.mock("@/features/instance-detail/api/instanceLogsApi", () => {
	return {
		useInstanceLogFiles: () => {
			return mockLogFilesState
		},
		useInstanceLogFileContent: () => {
			return mockFileContentState
		},
		useOpenInstanceLogLocation: () => {
			return { mutate: vi.fn(), isPending: false }
		},
		useSanitizeLogText: () => {
			return { mutateAsync: vi.fn(), isPending: false }
		},
		useUploadLogPaste: () => {
			return { mutateAsync: vi.fn(), isPending: false }
		},
	}
})

beforeEach(() => {
	mockStreamState.logs = [
		{
			seq: 1,
			timestamp: "12:00:00",
			thread: "main",
			source: "Minecraft",
			level: "info",
			message: "Loading textures",
			raw: "[12:00:00] [main/INFO]: Loading textures",
		},
		{
			seq: 2,
			timestamp: "12:00:01",
			thread: "main",
			source: "ModLoader",
			level: "warn",
			message: "Deprecated mixin config",
			raw: "[12:00:01] [main/WARN]: Deprecated mixin config",
		},
		{
			seq: 3,
			timestamp: "12:00:02",
			thread: "Render thread",
			source: "Sodium",
			level: "error",
			message: "Shader compile error",
			raw: "[12:00:02] [Render thread/ERROR]: Shader compile error",
		},
	]
	mockStreamState.isRunning = false
	mockStreamState.isLoading = false
	mockStreamState.isError = false
	mockStreamState.error = null
	mockStreamState.clearLogs = vi.fn()
	mockLogFilesState.data = []
	mockLogFilesState.isLoading = false
	mockLogFilesState.isError = false
	mockFileContentState.data = undefined
	mockFileContentState.isLoading = false
	mockFileContentState.isError = false
})

describe("LiveLogViewer", () => {
	it("filters rendered log lines by severity level and search query", () => {
		render(<LiveLogViewer instanceId="inst-1" />)

		expect(screen.getByText(/Loading textures/)).toBeTruthy()
		expect(screen.getByText(/Deprecated mixin config/)).toBeTruthy()
		expect(screen.getByText(/Shader compile error/)).toBeTruthy()

		fireEvent.click(screen.getByRole("tab", { name: /ERROR/ }))

		expect(screen.getByText(/Shader compile error/)).toBeTruthy()
		expect(screen.queryByText(/Loading textures/)).toBeNull()
		expect(screen.queryByText(/Deprecated mixin config/)).toBeNull()

		fireEvent.click(screen.getByRole("tab", { name: /All/ }))
		fireEvent.change(screen.getByPlaceholderText("Filter logs..."), {
			target: { value: "mixin" },
		})

		expect(screen.getByText(/Deprecated mixin config/)).toBeTruthy()
		expect(screen.queryByText(/Shader compile error/)).toBeNull()
	})

	it("renders distinct loading, error, and empty states in live console", () => {
		mockStreamState.logs = []
		mockStreamState.isLoading = true

		const { rerender } = render(<LiveLogViewer instanceId="inst-1" />)
		expect(screen.getByText("Loading live logs...")).toBeTruthy()

		mockStreamState.isLoading = false
		mockStreamState.isError = true
		mockStreamState.error = new Error("ipc failed")
		rerender(<LiveLogViewer instanceId="inst-1" />)
		expect(screen.getByText("ipc failed")).toBeTruthy()

		mockStreamState.isError = false
		mockStreamState.error = null
		rerender(<LiveLogViewer instanceId="inst-1" />)
		expect(screen.getByText("No output yet.")).toBeTruthy()
		expect(screen.getByText("Launch this instance to inspect live game output here.")).toBeTruthy()
	})

	it("keeps tab widths stable without counts and animates auto-scroll and jump-to-latest controls", async () => {
		render(<LiveLogViewer instanceId="inst-1" />)

		const allTab = screen.getByRole("tab", { name: "All" })
		const errorTab = screen.getByRole("tab", { name: "ERROR" })
		expect(allTab.textContent).toBe("All")
		expect(errorTab.textContent).toBe("ERROR")
		expect(screen.queryByText("3 lines")).toBeNull()

		expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull()
		const autoScrollButton = screen.getByRole("button", { name: "Auto-scroll" })
		fireEvent.click(autoScrollButton)

		expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy()
		fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }))
		await waitFor(() => {
			expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull()
		})

		fireEvent.click(screen.getByRole("tab", { name: "Log & Crash Files" }))
		await waitFor(() => {
			expect(screen.queryByRole("button", { name: "Auto-scroll" })).toBeNull()
		})
	})
})
