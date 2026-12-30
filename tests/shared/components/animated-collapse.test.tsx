import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"

afterEach(() => {
	vi.restoreAllMocks()
	vi.useRealTimers()
})

describe("AnimatedCollapse", () => {
	it("mounts expanded when show is true and unmounts after close transition", () => {
		const { rerender } = render(
			<AnimatedCollapse show={true}>
				<div>Panel Body</div>
			</AnimatedCollapse>,
		)

		const panel = screen.getByText("Panel Body").closest("[aria-hidden]")
		expect(panel).not.toBeNull()
		expect(panel?.getAttribute("aria-hidden")).toBe("false")
		expect(panel?.className).toContain("grid-rows-[1fr]")

		rerender(
			<AnimatedCollapse show={false}>
				<div>Panel Body</div>
			</AnimatedCollapse>,
		)

		const closingPanel = screen.getByText("Panel Body").closest("[aria-hidden]")
		expect(closingPanel?.getAttribute("aria-hidden")).toBe("true")
		expect(closingPanel?.className).toContain("grid-rows-[0fr]")

		if (closingPanel) {
			const event = new Event("transitionend", { bubbles: true })
			Object.defineProperty(event, "propertyName", { value: "grid-template-rows" })
			fireEvent(closingPanel, event)
		}

		expect(screen.queryByText("Panel Body")).toBeNull()
	})

	it("unmounts via safety fallback timer if transitionend never fires", () => {
		vi.useFakeTimers()

		const { rerender } = render(
			<AnimatedCollapse show={true}>
				<div>Timed Panel</div>
			</AnimatedCollapse>,
		)

		rerender(
			<AnimatedCollapse show={false}>
				<div>Timed Panel</div>
			</AnimatedCollapse>,
		)

		expect(screen.getByText("Timed Panel")).toBeTruthy()

		act(() => {
			vi.advanceTimersByTime(260)
		})

		expect(screen.queryByText("Timed Panel")).toBeNull()
	})
})
