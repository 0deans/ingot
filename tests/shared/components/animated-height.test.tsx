import { act, render, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import AnimatedHeight from "@/shared/components/motion/AnimatedHeight"

interface MockResizeObserverInstance {
	callback: ResizeObserverCallback
	observed: Element[]
}

const instances: MockResizeObserverInstance[] = []

class MockResizeObserver implements ResizeObserver {
	private readonly instance: MockResizeObserverInstance

	constructor(callback: ResizeObserverCallback) {
		this.instance = { callback, observed: [] }
		instances.push(this.instance)
	}

	observe(target: Element): void {
		this.instance.observed.push(target)
	}

	unobserve(target: Element): void {
		this.instance.observed = this.instance.observed.filter((item) => {
			return item !== target
		})
	}

	disconnect(): void {
		this.instance.observed = []
	}
}

const originalResizeObserver = globalThis.ResizeObserver

const triggerResize = (
	entryOverrides: Partial<ResizeObserverEntry> & { target: Element },
): void => {
	const observerInstance = instances[instances.length - 1]
	if (!observerInstance) {
		throw new Error("Expected MockResizeObserver to be instantiated")
	}

	const entry: ResizeObserverEntry = {
		borderBoxSize: entryOverrides.borderBoxSize ?? [],
		contentBoxSize: entryOverrides.contentBoxSize ?? [],
		contentRect: entryOverrides.contentRect ?? new DOMRectReadOnly(0, 0, 0, 0),
		devicePixelContentBoxSize: entryOverrides.devicePixelContentBoxSize ?? [],
		target: entryOverrides.target,
	}

	act(() => {
		observerInstance.callback([entry], new MockResizeObserver(observerInstance.callback))
	})
}

afterEach(() => {
	instances.length = 0
	globalThis.ResizeObserver = originalResizeObserver
})

describe("AnimatedHeight", () => {
	it("uses untransformed borderBoxSize height instead of scaled getBoundingClientRect height", async () => {
		globalThis.ResizeObserver = MockResizeObserver

		const { container } = render(
			<AnimatedHeight>
				<div>Content</div>
			</AnimatedHeight>,
		)

		const wrapper = container.firstElementChild
		const measuredChild = wrapper?.firstElementChild
		if (!(wrapper instanceof HTMLElement) || !(measuredChild instanceof HTMLElement)) {
			throw new Error("Expected AnimatedHeight wrapper and content elements")
		}

		// Simulate an ancestor scale(0.96) transform where getBoundingClientRect is scaled down
		measuredChild.getBoundingClientRect = () => {
			return new DOMRect(0, 0, 288, 255.36)
		}

		triggerResize({
			target: measuredChild,
			borderBoxSize: [{ blockSize: 266.2, inlineSize: 288 }],
		})

		await waitFor(() => {
			expect(wrapper.style.height).toBe("267px")
		})
	})

	it("falls back to offsetHeight when borderBoxSize is empty", async () => {
		globalThis.ResizeObserver = MockResizeObserver

		const { container } = render(
			<AnimatedHeight>
				<div>Content</div>
			</AnimatedHeight>,
		)

		const wrapper = container.firstElementChild
		const measuredChild = wrapper?.firstElementChild
		if (!(wrapper instanceof HTMLElement) || !(measuredChild instanceof HTMLElement)) {
			throw new Error("Expected AnimatedHeight wrapper and content elements")
		}

		Object.defineProperty(measuredChild, "offsetHeight", {
			configurable: true,
			value: 184,
		})
		measuredChild.getBoundingClientRect = () => {
			return new DOMRect(0, 0, 288, 176.64)
		}

		triggerResize({
			target: measuredChild,
			borderBoxSize: [],
		})

		await waitFor(() => {
			expect(wrapper.style.height).toBe("184px")
		})
	})
})
