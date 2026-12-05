import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import InstallSurface from "@/features/modpacks/components/InstallSurface"

const state = vi.hoisted(() => {
	return { breakpoint: "desktop" }
})

vi.mock("@/features/shell/hooks/useBreakpoint", () => ({
	useBreakpoint: () => {
		return state.breakpoint
	},
}))

describe("install presentation", () => {
	it("keeps the close control disabled while installation is pending", () => {
		state.breakpoint = "desktop"
		const onClose = vi.fn()
		render(
			<InstallSurface title="Install project" description="Modrinth" pending onClose={onClose}>
				<p>Installing</p>
			</InstallSurface>,
		)
		const close = screen.getByRole("button", { name: /close/i })
		expect(close.hasAttribute("disabled")).toBe(true)
		fireEvent.click(close)
		expect(onClose).not.toHaveBeenCalled()
	})
	it.each(["desktop", "tablet", "mobile"])(
		"uses the appropriate surface on %s and closes",
		async (breakpoint) => {
			state.breakpoint = breakpoint
			const onClose = vi.fn()
			render(
				<InstallSurface
					title="Install project"
					description="Modrinth"
					pending={false}
					onClose={onClose}
				>
					<p>Release selection</p>
				</InstallSurface>,
			)
			const dialog = screen.getByRole("dialog")
			const expectedSlot = breakpoint === "mobile" ? "drawer-popup" : "dialog-content"
			expect(dialog.getAttribute("data-slot")).toBe(expectedSlot)
			expect(screen.getByText("Release selection")).toBeTruthy()
			fireEvent.click(screen.getByRole("button", { name: /close/i }))
			await waitFor(() => {
				expect(onClose).toHaveBeenCalledOnce()
			})
		},
	)
})
