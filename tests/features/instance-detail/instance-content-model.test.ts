import { describe, expect, it } from "vitest"
import type { InstalledContent } from "@/bindings"
import {
	filterContentItems,
	prepareContentItems,
	stripMinecraftFormatting,
	toggleStringInSet,
} from "@/features/instance-detail/components/content/contentModel"
import { formatBytes } from "@/shared/lib/formatBytes"

const SAMPLE_ITEMS: InstalledContent[] = [
	{
		fileName: "sodium-fabric.jar",
		category: "mod",
		state: "enabled",
		sizeBytes: 1_536,
		modifiedAt: 1_700_000_000,
		origin: { kind: "unknown" },
		metadata: {
			modId: "sodium",
			name: "§bSodium§r",
			version: "0.6.0",
			description: "§7Modern   rendering   engine§r",
			authors: ["jellysquid3"],
			iconDataUrl: null,
			dependencies: [],
		},
	},
	{
		fileName: "lithium-fabric.jar.disabled",
		category: "mod",
		state: "disabled",
		sizeBytes: 2_097_152,
		modifiedAt: 1_700_000_000,
		origin: { kind: "unknown" },
		metadata: {
			modId: "lithium",
			name: "Lithium",
			version: "0.14.0",
			description: null,
			authors: ["2No2Name", "jellysquid3"],
			iconDataUrl: null,
			dependencies: [],
		},
	},
]

describe("contentModel & formatBytes", () => {
	it("formats byte sizes cleanly", () => {
		expect(formatBytes(500)).toBe("500 B")
		expect(formatBytes(1_536)).toBe("1.5 KB")
		expect(formatBytes(2_097_152)).toBe("2.0 MB")
	})

	it("strips Minecraft section formatting codes and normalizes whitespace", () => {
		expect(stripMinecraftFormatting("§bSodium§r   §7Mod")).toBe("Sodium Mod")
		expect(stripMinecraftFormatting("§a§lClean")).toBe("Clean")
	})

	it("prepares display metadata and filters by state and query", () => {
		const prepared = prepareContentItems(SAMPLE_ITEMS)
		expect(prepared[0]?.displayName).toBe("Sodium")
		expect(prepared[0]?.cleanDescription).toBe("Modern rendering engine")
		expect(prepared[0]?.formattedSize).toBe("1.5 KB")
		expect(prepared[1]?.authorsLabel).toBe("2No2Name and jellysquid3")
		expect(prepared[1]?.formattedSize).toBe("2.0 MB")

		expect(filterContentItems(prepared, "all", "")).toHaveLength(2)
		expect(filterContentItems(prepared, "enabled", "")).toHaveLength(1)
		expect(filterContentItems(prepared, "disabled", "")).toHaveLength(1)
		expect(filterContentItems(prepared, "all", "2no2name")).toHaveLength(1)
		expect(filterContentItems(prepared, "enabled", "lithium")).toHaveLength(0)
	})

	it("toggles string membership without mutating the source set", () => {
		const initial = new Set(["a.jar"])
		const added = toggleStringInSet(initial, "b.jar")
		expect(Array.from(added)).toEqual(["a.jar", "b.jar"])
		expect(Array.from(initial)).toEqual(["a.jar"])

		const removed = toggleStringInSet(added, "a.jar")
		expect(Array.from(removed)).toEqual(["b.jar"])
	})
})
