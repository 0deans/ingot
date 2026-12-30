import { describe, expect, it } from "vitest"
import {
	cyclePresetColorTag,
	formatHorizonReleaseLabel,
	formatPlaytimeSeconds,
	getColorTagDefinition,
	getLoaderEngine,
	getLoaderLabel,
	getRequiredJavaVersion,
	isVersionAtLeast,
	supportsMods,
} from "@/features/play/instanceModel"

describe("instanceModel", () => {
	describe("loader helpers", () => {
		it("returns human-readable labels for all loaders", () => {
			expect(getLoaderLabel("vanilla")).toBe("Vanilla")
			expect(getLoaderLabel("fabric")).toBe("Fabric")
			expect(getLoaderLabel("quilt")).toBe("Quilt")
			expect(getLoaderLabel("neoforge")).toBe("NeoForge")
			expect(getLoaderLabel("forge")).toBe("Forge")
			expect(getLoaderLabel("horizon")).toBe("Horizon")
		})

		it("returns the runtime engine for each loader", () => {
			expect(getLoaderEngine("vanilla")).toBe("Java")
			expect(getLoaderEngine("fabric")).toBe("Java")
			expect(getLoaderEngine("horizon")).toBe("Horizon")
		})

		it("identifies loaders that support mods", () => {
			expect(supportsMods("fabric")).toBe(true)
			expect(supportsMods("quilt")).toBe(true)
			expect(supportsMods("forge")).toBe(true)
			expect(supportsMods("neoforge")).toBe(true)
			expect(supportsMods("vanilla")).toBe(false)
			expect(supportsMods("horizon")).toBe(false)
		})
	})

	describe("color tag helpers", () => {
		it("resolves preset color tags", () => {
			const emerald = getColorTagDefinition("emerald")
			expect(emerald.id).toBe("emerald")
			expect(emerald.isCustom).toBe(false)

			const cyan = getColorTagDefinition("cyan")
			expect(cyan.id).toBe("cyan")
			expect(cyan.isCustom).toBe(false)
		})

		it("maps legacy color tag names to presets", () => {
			expect(getColorTagDefinition("green").id).toBe("emerald")
			expect(getColorTagDefinition("red").id).toBe("rose")
			expect(getColorTagDefinition("blue").id).toBe("cyan")
			expect(getColorTagDefinition("purple").id).toBe("violet")
			expect(getColorTagDefinition("pink").id).toBe("rose")
		})

		it("supports custom hex color tags", () => {
			const custom = getColorTagDefinition("#ff5500")
			expect(custom.id).toBe("#ff5500")
			expect(custom.hex).toBe("#ff5500")
			expect(custom.label).toBe("#FF5500")
			expect(custom.isCustom).toBe(true)
		})

		it("falls back to emerald for null or unknown values", () => {
			expect(getColorTagDefinition(null).id).toBe("emerald")
			expect(getColorTagDefinition(undefined).id).toBe("emerald")
			expect(getColorTagDefinition("unknown").id).toBe("emerald")
		})

		it("cycles through preset color tags", () => {
			expect(cyclePresetColorTag("emerald")).toBe("amber")
			expect(cyclePresetColorTag("amber")).toBe("rose")
			expect(cyclePresetColorTag("rose")).toBe("violet")
			expect(cyclePresetColorTag("violet")).toBe("cyan")
			expect(cyclePresetColorTag("cyan")).toBe("emerald")
			expect(cyclePresetColorTag("#123456")).toBe("emerald")
		})
	})

	describe("version and formatting helpers", () => {
		it("checks minimum game version", () => {
			expect(isVersionAtLeast("1.21.4", 1, 20)).toBe(true)
			expect(isVersionAtLeast("1.20", 1, 20)).toBe(true)
			expect(isVersionAtLeast("1.19.4", 1, 20)).toBe(false)
			expect(isVersionAtLeast("2.0", 1, 20)).toBe(true)
			expect(isVersionAtLeast("invalid", 1, 20)).toBe(false)
		})

		it("determines required Java version", () => {
			expect(getRequiredJavaVersion("1.21.1")).toBe(21)
			expect(getRequiredJavaVersion("1.20.4")).toBe(17)
			expect(getRequiredJavaVersion("1.18.2")).toBe(17)
			expect(getRequiredJavaVersion("1.17.1")).toBe(16)
			expect(getRequiredJavaVersion("1.16.5")).toBe(8)
			expect(getRequiredJavaVersion("1.12.2")).toBe(8)
		})

		it("formats playtime seconds", () => {
			expect(formatPlaytimeSeconds(0)).toBe("0m")
			expect(formatPlaytimeSeconds(-10)).toBe("0m")
			expect(formatPlaytimeSeconds(45 * 60)).toBe("45m")
			expect(formatPlaytimeSeconds(12 * 3600 + 30 * 60)).toBe("12h 30m")
			expect(formatPlaytimeSeconds(142 * 3600)).toBe("142h")
		})

		it("formats Horizon release labels cleanly while preserving Ingot version", () => {
			expect(
				formatHorizonReleaseLabel({
					name: "Horizon Android 26.3 (cb2cd02e374f, integration 8a8fea7596cf)",
					tag: "android-cb2cd02e374f-8a8fea7596cf",
				}),
			).toBe("Horizon Android 26.3")
			expect(
				formatHorizonReleaseLabel({
					name: "Horizon Android 26.3 · v0.6.7 (cb2cd02e374f, integration 8a8fea7596cf)",
					tag: "android-cb2cd02e374f-8a8fea7596cf",
				}),
			).toBe("Horizon Android 26.3 · v0.6.7")
		})
	})
})
