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
	it.each(["desktop", "tablet", "mobile"])(
		"uses the appropriate surface on %s and closes",
		async (breakpoint) => {
			state.breakpoint = breakpoint
			const onClose = vi.fn()
			render(
				<InstallSurface title="Project Atlas" description="Modrinth" onClose={onClose}>
					<p>Release selection</p>
				</InstallSurface>,
			)
			const dialog = screen.getByRole("dialog", { name: "Install Project Atlas" })
			expect(screen.getByRole("heading").textContent).toBe("Project Atlas")
			expect(screen.queryByText("Install")).toBeNull()
			expect(screen.getByText("Modrinth")).toBeTruthy()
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
