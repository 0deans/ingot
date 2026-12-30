import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { UnifiedContentVersion } from "@/bindings"
import ProjectVersions from "@/features/modpacks/components/ProjectVersions"

const makeRelease = (index: number): UnifiedContentVersion => {
	return {
		id: `release-${index}`,
		name: `Release ${index}`,
		versionNumber: String(index),
		gameVersions: ["1.20.1"],
		loaders: ["fabric"],
		versionType: "release",
		datePublished: "2025-01-01",
		downloads: 0,
		filename: `release-${index}.jar`,
		downloadUrl: "https://example.com/release.jar",
		sizeBytes: 1,
	}
}

describe("project release list", () => {
	it("omits irrelevant loader and absent date metadata for resource packs", () => {
		const release = { ...makeRelease(0), loaders: ["minecraft"], datePublished: "" }
		render(<ProjectVersions versions={[release]} projectType="resourcepack" onInstall={vi.fn()} />)
		expect(screen.getByText("1.20.1")).toBeTruthy()
		expect(screen.queryByText("minecraft")).toBeNull()
	})

	it("bounds the rendered rows for large catalogs and installs the chosen release", () => {
		const versions = Array.from({ length: 5000 }, (_, index) => {
			return makeRelease(index)
		})
		const onInstall = vi.fn()
		render(<ProjectVersions versions={versions} projectType="mod" onInstall={onInstall} />)
		expect(screen.getAllByRole("button", { name: /^install$/i })).toHaveLength(25)
		expect(screen.getByText(/Release 0/)).toBeTruthy()
		expect(screen.queryByText(/Release 25/)).toBeNull()
		fireEvent.click(screen.getByRole("button", { name: /next/i }))
		expect(screen.getByText(/Release 25/)).toBeTruthy()
		fireEvent.click(screen.getAllByRole("button", { name: /^install$/i })[0])
		expect(onInstall).toHaveBeenCalledWith("release-25")
	})
})
