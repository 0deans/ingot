import { fireEvent, render, screen } from "@testing-library/react"
import type { PropsWithChildren } from "react"
import { expect, it, vi } from "vitest"
import type { InstanceConfig, LaunchProgressEvent } from "@/bindings"
import DockedLaunchBar from "@/features/play/components/DockedLaunchBar"
import InstanceCardFooter from "@/features/play/components/InstanceCardFooter"
import LaunchBarIdentity from "@/features/play/components/launch-bar/LaunchBarIdentity"
import type { UseSelectedLaunchTargetResult } from "@/features/play/hooks/useSelectedLaunchTarget"

type MockLinkProps = PropsWithChildren<{ to: string; "aria-label"?: string }>

vi.mock("@tanstack/react-router", () => {
	return {
		Link: ({ children, to, "aria-label": ariaLabel }: MockLinkProps) => {
			return (
				<a href={to} aria-label={ariaLabel}>
					{children}
				</a>
			)
		},
	}
})

vi.mock("@/features/accounts/useActiveAccount", () => {
	return {
		useActiveAccount: () => {
			return { activeAccount: null }
		},
	}
})

vi.mock("@/features/play/api/instancesApi", () => {
	return {
		useInstanceWorlds: () => {
			return { data: [] }
		},
	}
})

vi.mock("@/features/play/hooks/useSelectedLaunchTarget", () => {
	return {
		useSelectedLaunchTarget: () => {
			return mockUseSelectedLaunchTarget()
		},
	}
})

const mockUseSelectedLaunchTarget = vi.fn<() => UseSelectedLaunchTargetResult>()

const progress: LaunchProgressEvent = {
	instanceId: "fabric-survival",
	phase: "Verifying",
	currentStep: 7,
	totalSteps: 10,
	percentage: 70,
	detail: "All game files verified",
}

const instance: InstanceConfig = {
	id: "fabric-survival",
	name: "Fabric Survival",
	gameVersion: "26.3",
	loader: "fabric",
	loaderVersion: null,
	javaPath: null,
	memoryMinMb: null,
	memoryMaxMb: 24 * 1024,
	icon: null,
	createdAt: 1_700_000_000,
	lastPlayed: null,
	totalPlayTimeSeconds: 0,
	jvmArgs: null,
	colorTag: "emerald",
}

it("shows launch progress without a cancel button on the instance card footer", () => {
	render(<InstanceCardFooter progress={progress} totalPlayTimeSeconds={0} lastPlayed={null} />)

	expect(screen.getByText("All game files verified")).toBeTruthy()
	expect(screen.getByText("70%")).toBeTruthy()
	expect(screen.queryByRole("button")).toBeNull()
})

it("shows launch and stop controls without Logs or Manage shortcuts", () => {
	const launch = vi.fn()
	const stop = vi.fn()
	mockUseSelectedLaunchTarget.mockReturnValue({
		isStopping: false,
		target: {
			kind: "java",
			instance,
			runningInstances: [{ instanceId: instance.id, pid: 4242, startedAt: 1_700_000_000 }],
			isRunning: true,
			progress: null,
			isLaunching: false,
		},
		actions: { launch, stop, cancelLaunch: vi.fn(), stopProcess: vi.fn() },
	})

	render(<DockedLaunchBar />)

	expect(screen.queryByRole("link", { name: "View Logs" })).toBeNull()
	expect(screen.queryByRole("link", { name: "Manage" })).toBeNull()
	fireEvent.click(screen.getByRole("button", { name: "Launch Another" }))
	fireEvent.click(screen.getByRole("button", { name: "Stop" }))
	expect(launch).toHaveBeenCalledOnce()
	expect(stop).toHaveBeenCalledOnce()
})

it.each([{ jvmArgs: null }, { jvmArgs: ["-Xmx24G"] }])(
	"shows the selected Java player without JVM details ($jvmArgs)",
	({ jvmArgs }) => {
		render(
			<LaunchBarIdentity
				target={{
					kind: "java",
					instance: { ...instance, jvmArgs },
					runningInstances: [],
					isRunning: false,
					progress: null,
					isLaunching: false,
				}}
				username="PlayerOne"
			/>,
		)

		expect(screen.getByText("Fabric Survival")).toBeTruthy()
		expect(screen.getByText("PlayerOne").parentElement?.textContent).toBe("Playing as PlayerOne")
	},
)
