import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import PlayEmptyState from "@/features/play/components/PlayEmptyState"

it("offers only creation in an empty library", () => {
	const create = vi.fn()
	render(
		<PlayEmptyState hasActiveFilters={false} onResetFilters={vi.fn()} onNewInstance={create} />,
	)
	expect(screen.queryByText(/import/i)).toBeNull()
	fireEvent.click(screen.getByRole("button", { name: "Create Instance" }))
	expect(create).toHaveBeenCalledOnce()
})

it("keeps the reset action when filters hide all instances", () => {
	const reset = vi.fn()
	render(<PlayEmptyState hasActiveFilters onResetFilters={reset} onNewInstance={vi.fn()} />)
	fireEvent.click(screen.getByRole("button", { name: "Reset Filters" }))
	expect(reset).toHaveBeenCalledOnce()
})
