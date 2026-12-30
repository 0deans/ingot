import { describe, expect, it } from "vitest"
import { resolveLegacyContentId } from "@/features/modpacks/contentIdentity"

describe("legacy project identity", () => {
	it("resolves explicit provider prefixes", () => {
		expect(resolveLegacyContentId("mr:shared-id")).toEqual({
			source: "modrinth",
			projectId: "shared-id",
		})
		expect(resolveLegacyContentId("cf:shared-id")).toEqual({
			source: "curseforge",
			projectId: "shared-id",
		})
	})

	it("does not guess an ambiguous provider", () => {
		expect(resolveLegacyContentId("shared-id")).toBeNull()
		expect(resolveLegacyContentId("other:shared-id")).toBeNull()
		expect(resolveLegacyContentId("mr:")).toBeNull()
	})
})
