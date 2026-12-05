import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expect, it } from "vitest"
import ControlsLabSection from "@/features/ui-test/components/ControlsLabSection"

it("shows both select controls and supports selection and search", async () => {
	render(<ControlsLabSection />)
	const user = userEvent.setup()
	await user.click(screen.getByRole("combobox", { name: "Select" }))
	await user.click(await screen.findByRole("option", { name: "Beta" }))
	expect(screen.getByRole("combobox", { name: "Select" }).textContent).toContain("Beta")
	await user.click(screen.getByRole("button", { name: "Searchable select" }))
	const search = screen.getByPlaceholderText("Search...")
	await user.type(search, "Gamma")
	expect(search).toHaveProperty("value", "Gamma")
})
