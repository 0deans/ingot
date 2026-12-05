import { describe, expect, it } from "vitest"
import {
	getDiscoveryLoaderFilter,
	getReleaseCompatibility,
} from "@/features/modpacks/compatibility"

describe("release compatibility", () => {
	it("keeps compatible fallback loaders visible in discovery", () => {
		expect(getDiscoveryLoaderFilter("quilt")).toBeUndefined()
		expect(getDiscoveryLoaderFilter("neoforge")).toBeUndefined()
		expect(getDiscoveryLoaderFilter("fabric")).toBe("fabric")
	})

	const fabricRelease = { gameVersions: ["1.20.1"], loaders: ["fabric"] }

	it("handles compatible loader exceptions and their boundaries", () => {
		expect(
			getReleaseCompatibility({ gameVersion: "1.20.1", loader: "quilt" }, fabricRelease, "mod"),
		).toBe("compatible")
		const forgeRelease = { gameVersions: ["1.20.1", "1.21"], loaders: ["forge"] }
		expect(
			getReleaseCompatibility({ gameVersion: "1.20.1", loader: "neoforge" }, forgeRelease, "mod"),
		).toBe("compatible")
		expect(
			getReleaseCompatibility({ gameVersion: "1.21", loader: "neoforge" }, forgeRelease, "mod"),
		).toBe("incompatible")
	})

	it("blocks vanilla mods and mismatched game versions", () => {
		expect(
			getReleaseCompatibility({ gameVersion: "1.20.1", loader: "vanilla" }, fabricRelease, "mod"),
		).toBe("incompatible")
		expect(
			getReleaseCompatibility({ gameVersion: "1.21", loader: "fabric" }, fabricRelease, "mod"),
		).toBe("incompatible")
	})

	it("does not impose loader requirements on resource packs or shaders", () => {
		expect(
			getReleaseCompatibility(
				{ gameVersion: "1.20.1", loader: "vanilla" },
				fabricRelease,
				"shader",
			),
		).toBe("compatible")
	})

	it("distinguishes missing metadata from verified compatibility", () => {
		expect(
			getReleaseCompatibility(
				{ gameVersion: "1.20.1", loader: "fabric" },
				{ gameVersions: [], loaders: [] },
				"mod",
			),
		).toBe("unknown")
		expect(
			getReleaseCompatibility(
				{ gameVersion: "1.20.1", loader: "fabric" },
				{ gameVersions: ["1.20.1"], loaders: [] },
				"mod",
			),
		).toBe("unknown")
	})
})
