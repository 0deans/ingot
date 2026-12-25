import { render, screen } from "@testing-library/react"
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
	it("keeps player counts visible without the server port", () => {
		const server: RunningProcess = {
			id: "server:local:42",
			name: "Local",
			kind: "server",
			engine: "Paper",
			account: "Port :25565 (2/10 Players)",
			pid: 42,
			ram: "—",
			cpu: "—",
			uptime: "1m",
			colorDot: "bg-sky-500",
			logs: [],
			serverStatus: "running",
		}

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
})
