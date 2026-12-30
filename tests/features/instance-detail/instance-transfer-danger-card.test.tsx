import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { InstanceConfig } from "@/bindings"
import ManagementCard from "@/features/instance-detail/components/settings/ManagementCard"

const baseInstance: InstanceConfig = {
	id: "inst-1",
	name: "Survival Pack",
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
	fullscreen: null,
	windowWidth: null,
	windowHeight: null,
	syncOptions: null,
	syncServers: null,
	syncResourcePacks: null,
	syncCommandHistory: null,
	syncCreativeHotbars: null,
	lastSyncedAt: null,
	group: null,
	colorTag: null,
}

let isDuplicatePending = false
let isDeletePending = false
const mockDuplicateMutate = vi.fn()
const mockDeleteMutate = vi.fn()

vi.mock("@tanstack/react-router", () => {
	return {
		Link: ({
			children,
			className,
		}: {
			children: ReactNode
			className?: string
			to?: string
			params?: Record<string, string>
		}) => {
			return <a className={className}>{children}</a>
		},
		useNavigate: () => {
			return vi.fn()
		},
	}
})

vi.mock("@/features/play/api/instancesApi", () => {
	return {
		useDuplicateInstance: () => {
			return { mutate: mockDuplicateMutate, isPending: isDuplicatePending }
		},
		useDeleteInstance: () => {
			return { mutate: mockDeleteMutate, isPending: isDeletePending }
		},
	}
})

beforeEach(() => {
	isDuplicatePending = false
	isDeletePending = false
	mockDuplicateMutate.mockReset()
	mockDeleteMutate.mockReset()
})

describe("ManagementCard", () => {
	it("shows animated duplicating state while duplicate mutation is pending", async () => {
		const { rerender } = render(<ManagementCard instance={baseInstance} isRunning={false} />)

		const idleBtn = screen.getByRole("button", { name: "Duplicate Instance" })
		if (!(idleBtn instanceof HTMLButtonElement)) {
			throw new Error("Expected Duplicate button")
		}
		expect(idleBtn.disabled).toBe(false)
		expect(idleBtn.getAttribute("aria-busy")).toBe("false")

		isDuplicatePending = true
		rerender(<ManagementCard instance={baseInstance} isRunning={false} />)

		const pendingBtn = await waitFor(() => {
			return screen.getByRole("button", { name: /Duplicating\.\.\./ })
		})
		if (!(pendingBtn instanceof HTMLButtonElement)) {
			throw new Error("Expected Duplicating button")
		}
		expect(pendingBtn.disabled).toBe(true)
		expect(pendingBtn.getAttribute("aria-busy")).toBe("true")
	})

	it("opens the DeleteInstanceDialog modal instead of an inline confirm banner", () => {
		render(<ManagementCard instance={baseInstance} isRunning={false} />)

		expect(screen.queryByText("Delete instance?")).toBeNull()

		fireEvent.click(screen.getByRole("button", { name: "Delete" }))

		expect(screen.getByText("Delete instance?")).toBeTruthy()
		expect(screen.getByRole("button", { name: "Delete Instance" })).toBeTruthy()
	})
})
