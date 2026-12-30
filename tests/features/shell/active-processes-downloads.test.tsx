import { fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import ActiveProcessesPopover from "@/features/shell/components/popovers/ActiveProcessesPopover"
import type { RunningProcess } from "@/shared/stores/useProcessStore"

describe("ActiveProcessesPopover downloads", () => {
	it("renders active downloads with progress percentage and without a stop button", () => {
		const downloadProcess: RunningProcess = {
			id: "installing:zombie-invade",
			name: "Zombie Invade 100 Days",
			kind: "download",
			engine: "Modpack",
			account: "",
			pid: 0,
			ram: "—",
			cpu: "—",
			uptime: "",
			colorDot: "bg-primary",
			logs: [],
			progress: {
				phase: "downloading",
				detail: "Downloading mods (14/40)",
				percentage: 35,
			},
			isPendingInstall: true,
		}

		render(
			<ActiveProcessesPopover
				open
				anchorRect={null}
				processes={[downloadProcess]}
				onClose={vi.fn()}
				onStopProcess={vi.fn()}
				onStopAll={vi.fn()}
			/>,
		)

		expect(screen.getByText("Zombie Invade 100 Days")).toBeTruthy()
		expect(screen.getByText("Downloading mods (14/40)")).toBeTruthy()
		expect(screen.getByText("35%")).toBeTruthy()
		expect(screen.queryByRole("button", { name: /^stop$/i })).toBeNull()
	})
})

describe("ActiveProcessesPopover servers", () => {
	const server: RunningProcess = {
		id: "server:local:42",
		name: "Local",
		kind: "server",
		engine: "Paper",
		account: "",
		playersLabel: "2/10",
		pid: 42,
		ram: "—",
		cpu: "—",
		uptime: "1m",
		colorDot: "bg-sky-500",
		logs: [],
		serverStatus: "running",
	}

	it("distinguishes stopping one process from stopping all processes", () => {
		const second = { ...server, id: "creative", name: "Creative", pid: 43 }
		const onStopProcess = vi.fn()
		const onStopAll = vi.fn()
		render(
			<ActiveProcessesPopover
				open
				anchorRect={null}
				processes={[server, second]}
				onClose={vi.fn()}
				onStopProcess={onStopProcess}
				onStopAll={onStopAll}
			/>,
		)

		fireEvent.click(screen.getByRole("button", { name: "Stop", description: "Creative" }))
		expect(onStopProcess).not.toHaveBeenCalled()
		expect(
			screen.getByRole("group", { name: "Stop Process", description: "Creative" }),
		).toBeTruthy()
		fireEvent.click(screen.getByRole("button", { name: "Stop", description: "Creative" }))
		expect(onStopProcess).toHaveBeenCalledWith("creative")
		expect(onStopAll).not.toHaveBeenCalled()

		fireEvent.click(screen.getByRole("button", { name: "Stop All" }))
		expect(onStopAll).not.toHaveBeenCalled()
		const bulkPrompt = screen.getByRole("group", { name: "Stop All" })
		expect(bulkPrompt.textContent).toContain("Running Processes (2)")
		fireEvent.click(within(bulkPrompt).getByRole("button", { name: "Stop All" }))
		expect(onStopAll).toHaveBeenCalledTimes(1)
		expect(onStopProcess).toHaveBeenCalledTimes(1)
	})

	it("dismisses a confirmation without closing the popup or stopping the process", () => {
		const onStopProcess = vi.fn()
		const onClose = vi.fn()
		render(
			<ActiveProcessesPopover
				open
				anchorRect={null}
				processes={[server]}
				onClose={onClose}
				onStopProcess={onStopProcess}
				onStopAll={vi.fn()}
			/>,
		)
		const stop = screen.getByRole("button", { name: "Stop" })
		fireEvent.click(stop)
		const cancel = screen.getByRole("button", { name: "Cancel" })
		expect(document.activeElement).toBe(cancel)
		fireEvent.keyDown(cancel, { key: "Escape" })
		expect(document.activeElement).toBe(stop)
		expect(screen.queryByRole("group", { name: "Stop Process" })).toBeNull()
		fireEvent.click(stop)
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
		expect(onClose).not.toHaveBeenCalled()
		expect(onStopProcess).not.toHaveBeenCalled()
	})

	it("keeps player counts visible without the server port", () => {
		render(
			<ActiveProcessesPopover
				open
				anchorRect={null}
				processes={[server]}
				onClose={vi.fn()}
				onStopProcess={vi.fn()}
				onStopAll={vi.fn()}
			/>,
		)

		expect(screen.queryByText(/25565/)).toBeNull()
		expect(screen.getByText("2/10")).toBeTruthy()
	})

	it("keeps the full process name available when similar names are shortened visually", () => {
		const prefix = "Modrinth synchronization server ".repeat(5)
		const first = { ...server, name: `${prefix}A` }
		const second = { ...server, id: "second", name: `${prefix}B`, pid: 43 }
		const onStopProcess = vi.fn()
		render(
			<ActiveProcessesPopover
				open
				anchorRect={null}
				processes={[first, second]}
				onClose={vi.fn()}
				onStopProcess={onStopProcess}
				onStopAll={vi.fn()}
			/>,
		)

		const stop = screen.getByRole("button", { name: "Stop", description: second.name })
		expect(stop.title).toContain(second.name)
		fireEvent.click(stop)
		fireEvent.click(screen.getByRole("button", { name: "Stop", description: second.name }))
		expect(onStopProcess).toHaveBeenCalledWith(second.id)
	})
})
