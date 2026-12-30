import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import DownloadCount from "@/features/modpacks/components/DownloadCount"

describe("download count", () => {
	it("shows a compact count and exposes the exact number", () => {
		render(<DownloadCount count={654314813} />)
		expect(screen.getByText("654.3M downloads")).toBeTruthy()
		expect(screen.getByLabelText("654,314,813 downloads")).toBeTruthy()
	})

	it("keeps small counts precise", () => {
		render(<DownloadCount count={42} />)
		expect(screen.getByText("42 downloads")).toBeTruthy()
	})
})
