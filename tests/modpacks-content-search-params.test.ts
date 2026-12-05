import { describe, expect, it } from "vitest"
import { buildContentSearchParams } from "@/features/modpacks/contentSearchParams"
import { modpacksSearchSchema } from "@/features/modpacks/search"

describe("content search parameters", () => {
	it("uses the modpack defaults and the backend's zero-based first page", () => {
		const search = modpacksSearchSchema.parse({})
		expect(buildContentSearchParams(search)).toEqual({
			source: "all",
			projectType: "modpack",
			query: null,
			gameVersion: null,
			loader: null,
			sort: "downloads",
			page: 0,
			pageSize: 24,
		})
	})

	it("passes validated filters and converts subsequent pages", () => {
		const search = modpacksSearchSchema.parse({
			q: "  create  ",
			category: "mod",
			source: "modrinth",
			version: "1.20.1",
			loader: "fabric",
			sort: "updated",
			page: "3",
			instance: "target",
		})
		expect(buildContentSearchParams(search)).toEqual({
			source: "modrinth",
			projectType: "mod",
			query: "create",
			gameVersion: "1.20.1",
			loader: "fabric",
			sort: "updated",
			page: 2,
			pageSize: 24,
		})
	})

	it("does not send a pack-only source for a different category", () => {
		const search = modpacksSearchSchema.parse({ category: "shader", source: "ftb" })
		expect(buildContentSearchParams(search).source).toBe("all")
	})
})
