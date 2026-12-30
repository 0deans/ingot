import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { InstanceConfig } from "@/bindings"
import DeleteInstanceDialog from "@/features/play/components/DeleteInstanceDialog"

const mockInstance: InstanceConfig = {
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

describe("DeleteInstanceDialog", () => {
	it("renders instance details and invokes cancel or confirm callbacks", () => {
		const onOpenChange = vi.fn()
		const onConfirm = vi.fn()

		render(
			<DeleteInstanceDialog
				instance={mockInstance}
				open={true}
				isPending={false}
				onOpenChange={onOpenChange}
				onConfirm={onConfirm}
			/>,
		)

		expect(screen.getByText("Delete instance?")).toBeTruthy()
		expect(screen.getByText("Survival Pack")).toBeTruthy()
		expect(screen.getByText(/1\.21\.4/)).toBeTruthy()
		const overlay = document.querySelector('[data-slot="dialog-overlay"]')
		expect(overlay?.className).toContain("dialog-below-titlebar")

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
		expect(onOpenChange).toHaveBeenCalledWith(false)

		fireEvent.click(screen.getByRole("button", { name: "Delete Instance" }))
		expect(onConfirm).toHaveBeenCalledTimes(1)
	})

	it("disables controls, shows deleting state, and blocks dismissal while pending", () => {
		const onOpenChange = vi.fn()
		const onConfirm = vi.fn()

		render(
			<DeleteInstanceDialog
				instance={mockInstance}
				open={true}
				isPending={true}
				onOpenChange={onOpenChange}
				onConfirm={onConfirm}
			/>,
		)

		const cancelButton = screen.getByRole("button", { name: "Cancel" })
		const confirmButton = screen.getByRole("button", { name: /Deleting\.\.\./ })
		if (
			!(cancelButton instanceof HTMLButtonElement) ||
			!(confirmButton instanceof HTMLButtonElement)
		) {
			throw new Error("Expected button elements")
		}
		expect(cancelButton.disabled).toBe(true)
		expect(confirmButton.disabled).toBe(true)
		expect(confirmButton.getAttribute("aria-busy")).toBe("true")
		expect(screen.queryByRole("button", { name: "Close" })).toBeNull()

		fireEvent.keyDown(document, { key: "Escape" })
		expect(onOpenChange).not.toHaveBeenCalled()
	})
})
