import { describe, expect, it } from "vitest"
import type { WorldSummary } from "@/bindings"
import {
	countWorldsByInstance,
	filterWorlds,
	sortWorlds,
} from "@/features/worlds/worldsModel"

const WORLDS: WorldSummary[] = [
	{
		folderName: "survival-main",
		displayName: "Alpha Base",
		instanceId: "inst-1",
		instanceName: "Fabric 1.21.4",
		gameMode: "Survival",
		isHardcore: false,
		seed: "123456789",
		lastPlayed: 2000,
		sizeBytes: 500_000,
		versionName: "1.21.4",
		icon: null,
		hasNether: true,
		hasTheEnd: false,
	},
	{
		folderName: "hardcore-run",
		displayName: "Zeta Hardcore",
		instanceId: "inst-2",
		instanceName: "Vanilla 1.21.5",
		gameMode: "Hardcore",
		isHardcore: true,
		seed: "987654321",
		lastPlayed: 3000,
		sizeBytes: 1_500_000,
		versionName: "1.21.5",
		icon: null,
		hasNether: true,
		hasTheEnd: true,
	},
	{
		folderName: "creative-test",
		displayName: "Build Lab",
		instanceId: "inst-1",
		instanceName: "Fabric 1.21.4",
		gameMode: "Creative",
		isHardcore: false,
		seed: null,
		lastPlayed: 1000,
		sizeBytes: 250_000,
		versionName: "1.21.4",
		icon: null,
		hasNether: false,
		hasTheEnd: false,
	},
]

describe("worldsModel", () => {
	it("filters worlds by instance, game mode, and search query", () => {
		expect(filterWorlds(WORLDS, { instanceId: null, mode: "all", query: "" })).toHaveLength(3)
		expect(filterWorlds(WORLDS, { instanceId: "inst-1", mode: "all", query: "" })).toHaveLength(2)
		expect(filterWorlds(WORLDS, { instanceId: null, mode: "Hardcore", query: "" })).toHaveLength(1)
		expect(filterWorlds(WORLDS, { instanceId: null, mode: "Creative", query: "" })).toHaveLength(1)
		expect(filterWorlds(WORLDS, { instanceId: null, mode: "all", query: "98765" })).toHaveLength(1)
	})

	it("sorts worlds by lastPlayed, name, and size", () => {
		expect(sortWorlds(WORLDS, "lastPlayed-desc")[0]?.folderName).toBe("hardcore-run")
		expect(sortWorlds(WORLDS, "name-asc")[0]?.folderName).toBe("survival-main")
		expect(sortWorlds(WORLDS, "size-asc")[0]?.folderName).toBe("creative-test")
	})

	it("counts worlds per instance", () => {
		const counts = countWorldsByInstance(WORLDS)
		expect(counts.get("inst-1")).toBe(2)
		expect(counts.get("inst-2")).toBe(1)
	})
})
