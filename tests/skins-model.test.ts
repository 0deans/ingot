import { describe, expect, it } from "vitest"
import type { ElySkinItem } from "@/bindings"
import type { UiAccountProfile } from "@/features/accounts/accountModel"
import {
	accountSupportsModelSelection,
	buildMySkinsList,
	canAccountApplySkins,
	mapModelFilterToBackendParam,
	mapSortToBackendParam,
	sortElySkinsPage,
} from "@/features/skins/skinsModel"

const ELY_ITEMS: ElySkinItem[] = [
	{
		id: 101,
		skinUrl: "https://skinsystem.ely.by/skins/knight.png",
		isSlim: false,
		countWearers: 200,
		countCubes: 50,
		countViews: 1000,
		tags: ["knight", "medieval"],
	},
	{
		id: 202,
		skinUrl: "https://skinsystem.ely.by/skins/mage.png",
		isSlim: true,
		countWearers: 150,
		countCubes: 300,
		countViews: 2500,
		tags: ["mage", "fantasy"],
	},
]

const ELY_ACCOUNT: UiAccountProfile = {
	id: "ely-1",
	username: "Builder",
	type: "Ely.by",
	badgeColor: "",
	avatarBg: "",
	uuid: "uuid-1",
	skinUrl: "https://skinsystem.ely.by/skins/builder.png",
	isActive: true,
	createdAt: 1000,
}

const OFFLINE_ACCOUNT: UiAccountProfile = {
	...ELY_ACCOUNT,
	id: "off-1",
	type: "Offline",
}

describe("skinsModel", () => {
	it("maps sort and model filters to backend query params", () => {
		expect(mapSortToBackendParam("latest")).toBe("time")
		expect(mapSortToBackendParam("wearers")).toBe("best")
		expect(mapModelFilterToBackendParam("slim")).toBe("slim")
		expect(mapModelFilterToBackendParam("classic")).toBe("steve")
		expect(mapModelFilterToBackendParam("any")).toBeNull()
	})

	it("sorts Ely.by page items by views and cubes", () => {
		expect(sortElySkinsPage(ELY_ITEMS, "views")[0]?.id).toBe(202)
		expect(sortElySkinsPage(ELY_ITEMS, "cubes")[0]?.id).toBe(202)
	})

	it("builds My Skins list with active skin, deduplication, and filters", () => {
		const all = buildMySkinsList(ELY_ACCOUNT, ELY_ITEMS, "any", "")
		expect(all).toHaveLength(3)
		expect(all[0]?.isCurrentAccountSkin).toBe(true)

		const slimOnly = buildMySkinsList(ELY_ACCOUNT, ELY_ITEMS, "slim", "")
		expect(slimOnly).toHaveLength(1)
		expect(slimOnly[0]?.elySkinId).toBe(202)

		const queried = buildMySkinsList(ELY_ACCOUNT, ELY_ITEMS, "any", "medieval")
		expect(queried).toHaveLength(1)
		expect(queried[0]?.elySkinId).toBe(101)
	})

	it("checks account skin capabilities", () => {
		expect(canAccountApplySkins(ELY_ACCOUNT)).toBe(true)
		expect(canAccountApplySkins(OFFLINE_ACCOUNT)).toBe(false)
		expect(canAccountApplySkins(null)).toBe(false)
		expect(accountSupportsModelSelection(ELY_ACCOUNT)).toBe(false)
		expect(accountSupportsModelSelection(OFFLINE_ACCOUNT)).toBe(true)
	})
})
