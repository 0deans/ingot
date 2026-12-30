import { fireEvent, render, screen, within } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { InstanceConfig, RunningInstanceSummary } from "@/bindings"
import type * as InstanceRuntimeModule from "@/features/play/hooks/useInstanceRuntime"
import { useInstanceRuntimeStore } from "@/features/play/hooks/useInstanceRuntime"
import MobileBottomBar from "@/features/shell/components/mobile/MobileBottomBar"

interface MockLinkProps {
	to: string
	params?: Record<string, string>
	className?: string
	children?: ReactNode
}

const mockJavaInstance: InstanceConfig = {
	id: "inst-java",
	name: "Fabric Survival",
	gameVersion: "1.21.4",
	loader: "fabric",
	loaderVersion: "0.16.10",
	javaPath: null,
	memoryMinMb: null,
	memoryMaxMb: null,
	icon: null,
	createdAt: 1_700_000_000,
	lastPlayed: null,
	totalPlayTimeSeconds: 0,
	jvmArgs: null,
	colorTag: "emerald",
}

const mockRunningSummary: RunningInstanceSummary = {
	instanceId: "inst-java",
	pid: 4242,
	startedAt: 1_700_000_000,
}

let mockSelectedInstanceId: string | null = "inst-java"
let mockSelectedInstance: InstanceConfig | null = mockJavaInstance
let mockRunningInstances: RunningInstanceSummary[] = []
let mockBedrockInstalled = false
let mockBedrockVersion: string | null = null

const mockUseSelectedInstance = vi.fn(() => {
	return {
		selectedInstanceId: mockSelectedInstanceId,
		selectedInstance: mockSelectedInstance,
		selectInstance: vi.fn(),
	}
})
const mockLaunchMutate = vi.fn()
const mockCancelLaunchMutate = vi.fn()
const mockKillMutate = vi.fn()
const mockKillProcessMutate = vi.fn()
const mockLaunchBedrockMutate = vi.fn()
const mockInstallBedrockMutate = vi.fn()

vi.mock("@tanstack/react-router", () => {
	return {
		Link: ({ to, params, className, children }: MockLinkProps) => {
			let href = to
			if (params) {
				for (const [key, value] of Object.entries(params)) {
					href = href.replace(`$${key}`, value)
				}
			}
			return (
				<a href={href} className={className}>
					{children}
				</a>
			)
		},
	}
})

vi.mock("@/features/play/hooks/useInstanceRuntime", async () => {
	const actual = await vi.importActual<typeof InstanceRuntimeModule>(
		"@/features/play/hooks/useInstanceRuntime",
	)
	return {
		...actual,
		useSelectedInstance: () => {
			return mockUseSelectedInstance()
		},
		useRunningInstanceList: () => {
			return mockRunningInstances
		},
		useInstanceLaunchProgress: () => {
			return null
		},
	}
})

vi.mock("@/features/play/api/instancesApi", () => {
	return {
		useLaunchInstance: () => {
			return { mutate: mockLaunchMutate, isPending: false }
		},
		useCancelLaunch: () => {
			return { mutate: mockCancelLaunchMutate, isPending: false }
		},
		useKillInstance: () => {
			return { mutate: mockKillMutate, isPending: false }
		},
		useKillInstanceProcess: () => {
			return { mutate: mockKillProcessMutate, isPending: false }
		},
	}
})

vi.mock("@/features/play/api/bedrockApi", () => {
	return {
		useBedrockClientStatus: () => {
			return {
				data: {
					isInstalled: mockBedrockInstalled,
					version: mockBedrockVersion,
				},
			}
		},
		useLaunchBedrockClient: () => {
			return { mutate: mockLaunchBedrockMutate, isPending: false }
		},
		useInstallBedrockClient: () => {
			return { mutate: mockInstallBedrockMutate, isPending: false }
		},
	}
})

vi.mock("@/features/settings/api/settingsApi", () => {
	return {
		useMemorySettings: () => {
			return { data: { minRamMb: 1024, maxRamMb: 4096 } }
		},
	}
})

beforeEach(() => {
	mockSelectedInstanceId = "inst-java"
	mockSelectedInstance = mockJavaInstance
	mockRunningInstances = []
	mockBedrockInstalled = false
	mockBedrockVersion = null

	mockUseSelectedInstance.mockClear()
	mockLaunchMutate.mockReset()
	mockCancelLaunchMutate.mockReset()
	mockKillMutate.mockReset()
	mockKillProcessMutate.mockReset()
	mockLaunchBedrockMutate.mockReset()
	mockInstallBedrockMutate.mockReset()

	useInstanceRuntimeStore.setState({ progressByInstance: {} })
})

describe("MobileBottomBar & MobileLaunchStrip", () => {
	it("renders nav tabs and only mounts the launch strip on the Play route", () => {
		const { rerender } = render(<MobileBottomBar currentPath="/settings" />)

		expect(screen.getByRole("navigation", { name: "Mobile Navigation" })).toBeTruthy()
		expect(screen.getByRole("link", { name: "Play" })).toBeTruthy()
		expect(screen.getByRole("button", { name: "More" })).toBeTruthy()
		expect(screen.queryByText("Fabric Survival")).toBeNull()
		expect(mockUseSelectedInstance).not.toHaveBeenCalled()

		rerender(<MobileBottomBar currentPath="/" />)

		expect(screen.getByText("Fabric Survival")).toBeTruthy()
		expect(mockUseSelectedInstance).toHaveBeenCalled()
	})

	it("launches selected Java instance with initial progress and stops it when running", () => {
		const { rerender } = render(<MobileBottomBar currentPath="/" />)

		const instanceLink = screen.getByRole("link", { name: /Fabric Survival/ })
		expect(instanceLink.getAttribute("href")).toBe("/instances/inst-java/mods")

		fireEvent.click(screen.getByRole("button", { name: "Play" }))
		expect(useInstanceRuntimeStore.getState().progressByInstance["inst-java"]?.phase).toBe(
			"preparing",
		)
		expect(mockLaunchMutate).toHaveBeenCalledWith(
			{ instanceId: "inst-java", quickPlay: null },
			expect.objectContaining({ onError: expect.any(Function) }),
		)

		mockRunningInstances = [mockRunningSummary]
		rerender(<MobileBottomBar currentPath="/" />)

		const stopButton = screen.getByRole("button", { name: "Stop" })
		expect(stopButton.textContent).toBe("")
		fireEvent.click(stopButton)
		expect(mockKillMutate).not.toHaveBeenCalled()
		expect(mockKillProcessMutate).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
		fireEvent.click(stopButton)
		fireEvent.click(screen.getByRole("button", { name: "Stop" }))
		expect(mockKillProcessMutate).toHaveBeenCalledWith(
			{ instanceId: "inst-java", pid: 4242 },
			expect.objectContaining({ onError: expect.any(Function) }),
		)
	})

	it.each(["one", "all"])(
		"confirms before stopping %s from the mobile process list",
		async (scope) => {
			mockRunningInstances = [mockRunningSummary, { ...mockRunningSummary, pid: 1234 }]
			render(<MobileBottomBar currentPath="/" />)
			fireEvent.click(screen.getByRole("button", { name: "Select running process to stop" }))
			const stops = await screen.findAllByRole("button", { name: "Stop" })
			if (scope === "one") {
				const second = stops[1]
				if (!second) throw new Error("Second process missing")
				fireEvent.click(second)
			} else {
				fireEvent.click(screen.getByRole("button", { name: "Stop All" }))
			}
			expect(mockKillProcessMutate).not.toHaveBeenCalled()
			expect(mockKillMutate).not.toHaveBeenCalled()
			const group = screen.getByRole("group", {
				name: scope === "one" ? "Stop Process" : "Stop All",
			})
			fireEvent.click(
				within(group).getByRole("button", { name: scope === "one" ? "Stop" : "Stop All" }),
			)
			if (scope === "one") {
				expect(mockKillProcessMutate).toHaveBeenCalledWith(
					{ instanceId: "inst-java", pid: 1234 },
					expect.objectContaining({ onError: expect.any(Function) }),
				)
				expect(mockKillMutate).not.toHaveBeenCalled()
			} else {
				expect(mockKillMutate).toHaveBeenCalledWith(
					"inst-java",
					expect.objectContaining({ onError: expect.any(Function) }),
				)
				expect(mockKillProcessMutate).not.toHaveBeenCalled()
			}
		},
	)
	it("cancels a bulk confirmation when the running copies change", async () => {
		mockRunningInstances = [mockRunningSummary, { ...mockRunningSummary, pid: 1234 }]
		const { rerender } = render(<MobileBottomBar currentPath="/" />)
		fireEvent.click(screen.getByRole("button", { name: "Select running process to stop" }))
		fireEvent.click(await screen.findByRole("button", { name: "Stop All" }))
		expect(screen.getByRole("group", { name: "Stop All" })).toBeTruthy()
		mockRunningInstances = [mockRunningSummary, { ...mockRunningSummary, pid: 9876 }]
		rerender(<MobileBottomBar currentPath="/" />)
		expect(screen.queryByRole("group", { name: "Stop All" })).toBeNull()
		expect(mockKillMutate).not.toHaveBeenCalled()
	})
	it("renders Bedrock install vs play states without an instance link", () => {
		mockSelectedInstanceId = "bedrock"
		mockSelectedInstance = null
		mockBedrockInstalled = false
		mockBedrockVersion = null

		const { rerender } = render(<MobileBottomBar currentPath="/" />)

		expect(screen.getByText("Minecraft: Bedrock Edition")).toBeTruthy()
		expect(screen.getByText("Bedrock · Not Installed")).toBeTruthy()
		expect(screen.queryByRole("link", { name: /Minecraft: Bedrock Edition/ })).toBeNull()

		fireEvent.click(screen.getByRole("button", { name: "Install" }))
		expect(mockInstallBedrockMutate).toHaveBeenCalledTimes(1)
		expect(mockLaunchBedrockMutate).not.toHaveBeenCalled()

		mockBedrockInstalled = true
		mockBedrockVersion = "1.21.50"
		rerender(<MobileBottomBar currentPath="/" />)

		expect(screen.getByText("Bedrock · v1.21.50")).toBeTruthy()
		fireEvent.click(screen.getByRole("button", { name: "Play" }))
		expect(mockLaunchBedrockMutate).toHaveBeenCalledTimes(1)
	})
})
