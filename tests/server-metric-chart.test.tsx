import { fireEvent, render, screen } from "@testing-library/react"
import { expect, test, vi } from "vitest"
import ServerMetricChart from "@/features/servers/components/ServerMetricChart"

test("starts on the left and keeps hover readings aligned as history grows", () => {
	const chart = (values: readonly (number | null)[]) => {
		return <ServerMetricChart label="CPU" values={values} max={100} format={String} />
	}
	const { rerender } = render(chart([10]))
	const figure = screen.getByRole("figure")
	const plot = figure.querySelector("svg")?.parentElement
	if (!plot) {
		throw new Error("Missing chart plot")
	}
	expect(plot.querySelector("line")?.getAttribute("x2")).toBe("0")
	vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 0, 590, 96))

	rerender(chart([10, 20]))
	expect(plot.querySelector("line")?.getAttribute("x2")).toBe("1")
	rerender(chart([10, 20, 30]))
	const caption = figure.querySelector("figcaption")
	fireEvent.pointerMove(plot, { clientX: 10 })
	expect(caption?.textContent).toBe("CPU10")
	fireEvent.pointerMove(plot, { clientX: 20 })
	expect(caption?.textContent).toBe("CPU20")
	rerender(chart([10, 20, null, 30, 40]))
	expect(caption?.textContent).toBe("CPU20")
	fireEvent.pointerMove(plot, { clientX: 300 })
	expect(caption?.textContent).toBe("CPU40")
	expect(plot.querySelectorAll("line")).toHaveLength(1)
	fireEvent.pointerMove(plot, { clientX: 30 })
	expect(caption?.textContent).toBe("CPU—")
	fireEvent.pointerLeave(plot)
	expect(caption?.textContent).toBe("CPU40")

	const fullHistory = Array.from({ length: 60 }, (_, index) => {
		return index
	})
	rerender(chart(fullHistory))
	expect(plot.querySelector("line")?.getAttribute("x2")).toBe("59")
	fireEvent.pointerMove(plot, { clientX: 10 })
	expect(caption?.textContent).toBe("CPU0")
	rerender(chart([...fullHistory.slice(1), 60]))
	expect(caption?.textContent).toBe("CPU1")
})
