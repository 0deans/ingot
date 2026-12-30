import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import ImageLightbox from "@/shared/components/ImageLightbox"

describe("image lightbox", () => {
	it("navigates with arrows and retries a failed image", () => {
		const previous = vi.fn()
		const next = vi.fn()
		render(
			<ImageLightbox
				url="https://example.com/image.png"
				alt="Example"
				index={0}
				count={2}
				onClose={vi.fn()}
				onPrevious={previous}
				onNext={next}
			/>,
		)
		fireEvent.keyDown(window, { key: "ArrowLeft" })
		fireEvent.keyDown(window, { key: "ArrowRight" })
		expect(previous).toHaveBeenCalledOnce()
		expect(next).toHaveBeenCalledOnce()
		fireEvent.error(screen.getByRole("img", { name: "Example" }))
		fireEvent.click(screen.getByRole("button", { name: /retry/i }))
		expect(screen.getByRole("img", { name: "Example" })).toBeTruthy()
	})

	it("suspends navigation during confirmation and hides controls for a single image", () => {
		const previous = vi.fn()
		render(
			<ImageLightbox
				url="https://example.com/image.png"
				alt="Example"
				index={0}
				count={1}
				disabledKeyboard
				onClose={vi.fn()}
				onPrevious={previous}
				onNext={vi.fn()}
			/>,
		)
		fireEvent.keyDown(window, { key: "ArrowLeft" })
		expect(previous).not.toHaveBeenCalled()
		expect(screen.queryByRole("button", { name: /previous/i })).toBeNull()
	})

	it("does not close on backdrop clicks and closes via the close button", () => {
		const onClose = vi.fn()
		render(
			<ImageLightbox
				url="https://example.com/image.png"
				alt="Example"
				index={0}
				count={1}
				onClose={onClose}
				onPrevious={vi.fn()}
				onNext={vi.fn()}
			/>,
		)
		expect(screen.queryByRole("button", { name: /dismiss/i })).toBeNull()
		const stage = screen.getByRole("img", { name: "Example" }).parentElement
		if (!stage) {
			throw new Error("Expected lightbox stage container")
		}
		fireEvent.pointerDown(stage)
		fireEvent.click(stage)
		expect(onClose).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole("button", { name: /close/i }))
		expect(onClose).toHaveBeenCalledOnce()
	})
})
