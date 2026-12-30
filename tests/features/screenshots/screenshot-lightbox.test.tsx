import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { ScreenshotInfo } from "@/bindings"
import LightboxModal from "@/features/screenshots/components/LightboxModal"

vi.mock("@tauri-apps/api/core", () => ({
	convertFileSrc: (path: string) => {
		return `https://example.com/${path}`
	},
}))

vi.mock("@/features/screenshots/api/screenshotsApi", () => ({
	useRevealScreenshotFile: () => {
		return { mutate: vi.fn() }
	},
}))

vi.mock("@/features/screenshots/hooks/useCopyScreenshotImage", () => ({
	useCopyScreenshotImage: () => {
		return { mutate: vi.fn(), isPending: false }
	},
}))

const screenshot: ScreenshotInfo = {
	id: "one",
	instanceId: "instance",
	instanceName: "Instance",
	fileName: "one.png",
	filePath: "one.png",
	thumbnailPath: null,
	fileSizeBytes: 100,
	createdAt: 1,
	modifiedAt: 1,
}

describe("screenshot lightbox", () => {
	it("suspends delete during confirmation and closes when the final screenshot is removed", async () => {
		const onRequestDelete = vi.fn()
		const props = {
			currentIndex: 0,
			totalCount: 1,
			onClose: vi.fn(),
			onPrevious: vi.fn(),
			onNext: vi.fn(),
			onRequestDelete,
		}
		const view = render(
			<LightboxModal {...props} screenshot={screenshot} disabledKeyboard={false} />,
		)
		fireEvent.keyDown(window, { key: "Delete" })
		expect(onRequestDelete).toHaveBeenCalledOnce()
		view.rerender(<LightboxModal {...props} screenshot={screenshot} disabledKeyboard />)
		fireEvent.keyDown(window, { key: "Delete" })
		expect(onRequestDelete).toHaveBeenCalledOnce()
		view.rerender(
			<LightboxModal
				{...props}
				screenshot={null}
				disabledKeyboard={false}
				totalCount={0}
				currentIndex={-1}
			/>,
		)
		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull()
		})
	})
})
