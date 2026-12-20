import { render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import CreateInstanceVersionSection from "@/features/play/components/create/CreateInstanceVersionSection"

vi.mock("@/features/play/api/versionsApi", () => {
	return {
		useGameVersions: () => {
			return {
				data: [{ id: "1.21.4", type: "release" }],
				isLoading: false,
			}
		},
		useHorizonReleases: () => {
			return {
				data: [],
				error: null,
				refetch: vi.fn(),
				isLoading: false,
			}
		},
		useLoaderVersions: () => {
			return {
				data: [],
				isLoading: false,
			}
		},
	}
})

afterEach(() => {
	vi.unstubAllGlobals()
})

describe("CreateInstanceVersionSection Android loader filtering", () => {
	it("shows Vanilla, Fabric, Quilt, and Horizon while hiding Forge and NeoForge on Android", () => {
		vi.stubGlobal("IngotHost", {
			isAndroidApp: () => {
				return true
			},
		})
		render(
			<CreateInstanceVersionSection
				loader="vanilla"
				gameVersion="1.21.4"
				loaderVersion=""
				gameVersionError={null}
				onLoaderChange={vi.fn()}
				onGameVersionChange={vi.fn()}
				onLoaderVersionChange={vi.fn()}
			/>,
		)

		expect(screen.getByRole("button", { name: /vanilla/i })).toBeTruthy()
		expect(screen.getByRole("button", { name: /fabric/i })).toBeTruthy()
		expect(screen.getByRole("button", { name: /quilt/i })).toBeTruthy()
		expect(screen.getByRole("button", { name: /horizon/i })).toBeTruthy()
		expect(screen.queryByRole("button", { name: /\bforge\b/i })).toBeNull()
		expect(screen.queryByRole("button", { name: /neoforge/i })).toBeNull()
	})

	it("shows all loaders including Forge and NeoForge on desktop", () => {
		render(
			<CreateInstanceVersionSection
				loader="vanilla"
				gameVersion="1.21.4"
				loaderVersion=""
				gameVersionError={null}
				onLoaderChange={vi.fn()}
				onGameVersionChange={vi.fn()}
				onLoaderVersionChange={vi.fn()}
			/>,
		)

		expect(screen.getByRole("button", { name: /\bforge\b/i })).toBeTruthy()
		expect(screen.getByRole("button", { name: /neoforge/i })).toBeTruthy()
	})
})
