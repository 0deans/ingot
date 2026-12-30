import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { Slider } from "@/shared/ui/slider"

it("reports numeric steps during adjustment and commits on release", () => {
	const change = vi.fn()
	const commit = vi.fn()
	render(
		<Slider
			aria-label="Radius"
			aria-valuetext="0.5 rem"
			min={0}
			max={1.25}
			step={0.05}
			value={0.5}
			onValueChange={change}
			onCommit={commit}
		/>,
	)
	const slider = screen.getByRole("slider", { name: "Radius" })
	expect(slider.getAttribute("aria-valuetext")).toBe("0.5 rem")
	fireEvent.change(slider, { target: { value: "0.55" } })
	expect(change).toHaveBeenCalledWith(0.55)
	expect(commit).not.toHaveBeenCalled()
	fireEvent.pointerUp(slider)
	expect(commit).toHaveBeenCalledTimes(1)
	fireEvent.keyUp(slider, { key: "ArrowRight" })
	expect(commit).toHaveBeenCalledTimes(2)
})

it("disables adjustment when only one allocation is available", () => {
	render(<Slider aria-label="RAM" min={256} max={256} value={256} onValueChange={vi.fn()} />)
	expect(screen.getByRole("slider", { name: "RAM" })).toHaveProperty("disabled", true)
})
