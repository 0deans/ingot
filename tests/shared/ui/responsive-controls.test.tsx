import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import SegmentedControl from "@/shared/components/motion/SegmentedControl"
import SearchInput from "@/shared/ui/search-input"

afterEach(() => {
	vi.unstubAllGlobals()
})

it("keeps the search description accessible when only a compact hint fits", () => {
	const observers = new Set<ResizeObserver>()
	const resize = new Set<() => void>()
	class TestObserver {
		constructor(callback: ResizeObserverCallback) {
			observers.add(this)
			resize.add(() => {
				callback([], this)
			})
		}
		observe = vi.fn()
		unobserve = vi.fn()
		disconnect = () => {
			observers.delete(this)
		}
	}
	vi.stubGlobal("ResizeObserver", TestObserver)
	const hint = "Search worlds by name, folder, instance, or seed..."
	const onChange = vi.fn()
	const { unmount } = render(<SearchInput value="" onChange={onChange} placeholder={hint} />)
	const text = screen.getByText(hint)
	const field = screen.getByRole("textbox", { name: hint })
	let available = 140
	Object.defineProperty(text.parentElement, "clientWidth", {
		get: () => {
			return available
		},
	})
	Object.defineProperty(text, "offsetWidth", { value: 270 })
	const measure = () => {
		for (const notify of resize) {
			notify()
		}
	}
	act(measure)
	expect(field).toHaveProperty("placeholder", "Search...")
	expect(screen.getByRole("textbox", { name: hint })).toBe(field)
	fireEvent.change(field, { target: { value: "Survival" } })
	expect(onChange).toHaveBeenCalledWith("Survival")
	available = 400
	act(measure)
	expect(field).toHaveProperty("placeholder", hint)
	unmount()
	expect(observers.size).toBe(0)
})

it("reveals a newly selected tab outside the horizontal viewport", () => {
	vi.stubGlobal("matchMedia", () => {
		return { matches: true }
	})
	const options = [
		{ value: "first", label: "First" },
		{ value: "last", label: "Last" },
	]
	const select = vi.fn()
	const { rerender } = render(
		<SegmentedControl options={options} value="first" onChange={select} />,
	)
	const tabs = screen.getByRole("tablist")
	const last = screen.getByRole("tab", { name: "Last" })
	Object.defineProperties(tabs, { clientWidth: { value: 180 }, scrollWidth: { value: 420 } })
	Object.defineProperties(last, { offsetLeft: { value: 320 }, offsetWidth: { value: 90 } })
	tabs.scrollTo = (options?: ScrollToOptions | number) => {
		if (typeof options === "object") {
			tabs.scrollLeft = Math.min(options.left ?? 0, tabs.scrollWidth - tabs.clientWidth)
		}
	}
	rerender(<SegmentedControl options={options} value="last" onChange={select} />)
	expect(tabs.scrollLeft).toBeLessThanOrEqual(last.offsetLeft)
	expect(tabs.scrollLeft + tabs.clientWidth).toBeGreaterThanOrEqual(
		last.offsetLeft + last.offsetWidth,
	)
})
