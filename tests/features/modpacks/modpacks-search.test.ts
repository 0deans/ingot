import { describe, expect, it } from "vitest"
import { modpacksSearchSchema } from "@/features/modpacks/search"

describe("modpacks search validation", () => {
	it("keeps supported filters and normalizes text and page", () => {
		expect(
			modpacksSearchSchema.parse({
				q: "  create  ",
				category: "modpack",
				source: "ftb",
				version: " 1.20.1 ",
				loader: "forge",
				sort: "updated",
				page: "2",
				instance: " instance-id ",
			}),
		).toEqual({
			q: "create",
			category: "modpack",
			source: "ftb",
			version: "1.20.1",
			loader: "forge",
			sort: "updated",
			page: 2,
			instance: "instance-id",
		})
	})

	it("clears pack-only sources for other categories", () => {
		for (const source of ["ftb", "technic", "atlauncher"]) {
			expect(modpacksSearchSchema.parse({ category: "mod", source }).source).toBeUndefined()
		}
		expect(modpacksSearchSchema.parse({ category: "shader", source: "modrinth" }).source).toBe(
			"modrinth",
		)
	})

	it("rejects malformed filters and unsafe pagination", () => {
		const search = modpacksSearchSchema.parse({
			q: "  ",
			category: "unknown",
			source: "unknown",
			version: 42,
			loader: "vanilla",
			sort: "unknown",
			page: "178956972",
			instance: {},
		})
		expect(
			Object.values(search).every((value) => {
				return value === undefined
			}),
		).toBe(true)
		expect(modpacksSearchSchema.parse({ page: -1 }).page).toBeUndefined()
		expect(modpacksSearchSchema.parse({ page: 1.5 }).page).toBeUndefined()
	})
})
