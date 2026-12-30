import { describe, expect, it } from "vitest"
import type { ExportPreviewEntry } from "@/bindings"
import {
	computeSectionStats,
	computeSelectedBytes,
	cycleEnvSupport,
	formatExportBytes,
	getDefaultSelectedPaths,
	matchesNormalizedSection,
	prepareExportEntries,
	supportsSideSelectorNormalized,
	toFileSideEntries,
	toggleSectionPaths,
	toggleSinglePath,
} from "@/features/instance-detail/components/export/exportModel"

const SAMPLE_ENTRIES: ExportPreviewEntry[] = [
	{ path: "mods/sodium.jar", sizeBytes: 1500, defaultIncluded: true },
	{ path: "mods/iris.jar", sizeBytes: 2500, defaultIncluded: false },
	{ path: "resourcepacks/faithful.zip", sizeBytes: 4096, defaultIncluded: true },
	{ path: "shaderpacks/complementary.zip", sizeBytes: 8192, defaultIncluded: false },
	{ path: "saves/world-1/level.dat", sizeBytes: 512, defaultIncluded: false },
	{ path: "config/sodium-options.json", sizeBytes: 256, defaultIncluded: true },
	{ path: "options.txt", sizeBytes: 128, defaultIncluded: true },
	{ path: "optionsof.txt", sizeBytes: 64, defaultIncluded: false },
]

describe("exportModel", () => {
	it("formats byte sizes cleanly", () => {
		expect(formatExportBytes(0)).toBe("0 B")
		expect(formatExportBytes(512)).toBe("512 B")
		expect(formatExportBytes(2048)).toBe("2.0 KB")
		expect(formatExportBytes(5 * 1024 * 1024)).toBe("5.0 MB")
	})

	it("matches normalized paths to export sections", () => {
		expect(matchesNormalizedSection("mods/sodium.jar", "mods")).toBe(true)
		expect(matchesNormalizedSection("resourcepacks/pack.zip", "resourcepacks")).toBe(true)
		expect(matchesNormalizedSection("shaderpacks/shaders.zip", "shaderpacks")).toBe(true)
		expect(matchesNormalizedSection("saves/world/level.dat", "worlds")).toBe(true)
		expect(matchesNormalizedSection("config/app.toml", "config")).toBe(true)
		expect(matchesNormalizedSection("options.txt", "options")).toBe(true)
		expect(matchesNormalizedSection("optionsof.txt", "options")).toBe(true)
		expect(matchesNormalizedSection("logs/latest.log", "mods")).toBe(false)
	})

	it("detects entries that support client/server side selectors", () => {
		expect(supportsSideSelectorNormalized("mods/sodium.jar")).toBe(true)
		expect(supportsSideSelectorNormalized("resourcepacks/pack.zip")).toBe(true)
		expect(supportsSideSelectorNormalized("shaderpacks/bsl.zip")).toBe(true)
		expect(supportsSideSelectorNormalized("config/app.toml")).toBe(false)
		expect(supportsSideSelectorNormalized("saves/world/level.dat")).toBe(false)
	})

	it("computes default selections, section stats, and total selected bytes", () => {
		const prepared = prepareExportEntries(SAMPLE_ENTRIES)
		const defaults = getDefaultSelectedPaths(SAMPLE_ENTRIES)

		expect(Array.from(defaults)).toEqual([
			"mods/sodium.jar",
			"resourcepacks/faithful.zip",
			"config/sodium-options.json",
			"options.txt",
		])

		expect(computeSelectedBytes(prepared, defaults)).toBe(1500 + 4096 + 256 + 128)

		const stats = computeSectionStats(prepared, defaults)
		expect(stats).toEqual({
			mods: { selected: 1, total: 2 },
			resourcepacks: { selected: 1, total: 1 },
			shaderpacks: { selected: 0, total: 1 },
			worlds: { selected: 0, total: 1 },
			config: { selected: 1, total: 1 },
			options: { selected: 1, total: 2 },
		})
	})

	it("toggles sections and individual paths without mutating prior sets", () => {
		const prepared = prepareExportEntries(SAMPLE_ENTRIES)
		const initial = getDefaultSelectedPaths(SAMPLE_ENTRIES)

		const withAllMods = toggleSectionPaths(initial, prepared, "mods", true)
		expect(withAllMods.has("mods/iris.jar")).toBe(true)
		expect(initial.has("mods/iris.jar")).toBe(false)

		const withoutMods = toggleSectionPaths(withAllMods, prepared, "mods", false)
		expect(withoutMods.has("mods/sodium.jar")).toBe(false)
		expect(withoutMods.has("mods/iris.jar")).toBe(false)
		expect(withoutMods.has("config/sodium-options.json")).toBe(true)

		const toggled = toggleSinglePath(initial, "mods/iris.jar")
		expect(toggled.has("mods/iris.jar")).toBe(true)
		const untoggled = toggleSinglePath(toggled, "mods/iris.jar")
		expect(untoggled.has("mods/iris.jar")).toBe(false)
	})

	it("cycles environment support values and serializes FileSide entries", () => {
		expect(cycleEnvSupport("required")).toBe("optional")
		expect(cycleEnvSupport("optional")).toBe("unsupported")
		expect(cycleEnvSupport("unsupported")).toBe("required")

		expect(
			toFileSideEntries({
				"mods/sodium.jar": { client: "required", server: "unsupported" },
			}),
		).toEqual([{ path: "mods/sodium.jar", client: "required", server: "unsupported" }])
	})
})
