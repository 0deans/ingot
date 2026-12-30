import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import SearchableSelect, { type SearchableSelectOption } from "@/shared/ui/searchable-select"

vi.mock("@tanstack/react-virtual", () => ({
	useVirtualizer: ({ count }: { count: number }) => {
		return {
			measure: () => {},
			getTotalSize: () => {
				return count * 30
			},
			getVirtualItems: () => {
				return Array.from({ length: Math.min(count, 10) }, (_, index) => {
					return { index, start: index * 30, size: 30, key: index }
				})
			},
		}
	},
}))

describe("searchable release selection", () => {
	it("finds older releases without rendering the entire list and prevents disabled selection", async () => {
		const options: SearchableSelectOption[] = Array.from({ length: 4000 }, (_, index) => {
			return {
				value: `release-${index}`,
				label: `Release ${index}`,
				keywords: [`game-${index}`],
				disabled: index === 3999,
				disabledReason: index === 3999 ? "Incompatible" : undefined,
			}
		})
		const onValueChange = vi.fn()
		render(
			<SearchableSelect
				value=""
				options={options}
				onValueChange={onValueChange}
				placeholder="Choose release"
				searchPlaceholder="Search releases"
			/>,
		)
		fireEvent.click(screen.getByRole("button", { name: /choose release/i }))
		const search = await screen.findByPlaceholderText("Search releases")
		expect(screen.queryByText("Release 3999")).toBeNull()
		fireEvent.change(search, { target: { value: "game-3999" } })
		const disabled = await screen.findByRole("button", { name: /release 3999/i })
		expect(disabled.hasAttribute("disabled")).toBe(true)
		fireEvent.click(disabled)
		expect(onValueChange).not.toHaveBeenCalled()
		fireEvent.change(search, { target: { value: "game-3998" } })
		await waitFor(() => {
			expect(screen.queryByText("Release 3999")).toBeNull()
		})
		fireEvent.click(await screen.findByRole("button", { name: /release 3998/i }))
		expect(onValueChange).toHaveBeenCalledWith("release-3998")
	})
})
