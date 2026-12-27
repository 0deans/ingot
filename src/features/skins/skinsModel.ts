import type { TFunction } from "i18next"
import type { ElySkinItem } from "@/bindings"
import type { UiAccountProfile } from "@/features/accounts/accountModel"
import { i18n } from "@/shared/i18n/i18n"

export type SkinsTab = "catalog" | "my-skins" | "upload"
export type SkinSortOption = "wearers" | "latest" | "views" | "cubes"
export type SkinModelFilter = "any" | "classic" | "slim"
export type SkinArmModel = "classic" | "slim"

export interface SkinDisplayItem {
	key: string
	elySkinId: number | null
	title: string
	skinUrl: string
	isSlim: boolean
	isCurrentAccountSkin: boolean
	countWearers: number | null
	tags: string[]
}

export const isSkinSortOption = (value: string): value is SkinSortOption => {
	return value === "wearers" || value === "latest" || value === "views" || value === "cubes"
}

export const isSkinModelFilter = (value: string): value is SkinModelFilter => {
	return value === "any" || value === "classic" || value === "slim"
}

export const mapSortToBackendParam = (sort: SkinSortOption): string => {
	if (sort === "latest") {
		return "time"
	}
	return "best"
}

export const mapModelFilterToBackendParam = (model: SkinModelFilter): string | null => {
	if (model === "slim") {
		return "slim"
	}
	if (model === "classic") {
		return "steve"
	}
	return null
}

export const mapElyItemToDisplay = (item: ElySkinItem, t: TFunction = i18n.t): SkinDisplayItem => {
	const primaryTag = item.tags[0]
	const title = primaryTag ? primaryTag : t("skins.fallbackTitle", { id: item.id })
	return {
		key: `ely-${item.id}`,
		elySkinId: item.id,
		title,
		skinUrl: item.skinUrl,
		isSlim: item.isSlim,
		isCurrentAccountSkin: false,
		countWearers: item.countWearers,
		tags: item.tags,
	}
}

export const sortElySkinsPage = (
	items: readonly ElySkinItem[],
	sort: SkinSortOption,
): ElySkinItem[] => {
	if (sort === "wearers" || sort === "latest") {
		return [...items]
	}
	const copy = [...items]
	copy.sort((a, b) => {
		if (sort === "views") {
			return b.countViews - a.countViews
		}
		return b.countCubes - a.countCubes
	})
	return copy
}

export const buildMySkinsList = (
	activeAccount: UiAccountProfile | null,
	elyUploads: readonly ElySkinItem[],
	modelFilter: SkinModelFilter,
	searchQuery: string,
): SkinDisplayItem[] => {
	const items: SkinDisplayItem[] = []
	const seenUrls = new Set<string>()

	if (activeAccount?.skinUrl) {
		seenUrls.add(activeAccount.skinUrl)
		items.push({
			key: `current-${activeAccount.id}`,
			elySkinId: null,
			title: activeAccount.username,
			skinUrl: activeAccount.skinUrl,
			isSlim: false,
			isCurrentAccountSkin: true,
			countWearers: null,
			tags: [],
		})
	}

	for (const upload of elyUploads) {
		if (seenUrls.has(upload.skinUrl)) {
			continue
		}
		seenUrls.add(upload.skinUrl)
		items.push(mapElyItemToDisplay(upload))
	}

	const normalizedQuery = searchQuery.trim().toLowerCase()
	return items.filter((item) => {
		if (modelFilter === "slim" && !item.isSlim) {
			return false
		}
		if (modelFilter === "classic" && item.isSlim) {
			return false
		}
		if (normalizedQuery.length === 0) {
			return true
		}
		const titleMatch = item.title.toLowerCase().includes(normalizedQuery)
		const tagMatch = item.tags.some((tag) => {
			return tag.toLowerCase().includes(normalizedQuery)
		})
		return titleMatch || tagMatch
	})
}

export const canAccountApplySkins = (account: UiAccountProfile | null): boolean => {
	if (!account) {
		return false
	}
	return account.type === "Microsoft" || account.type === "Ely.by"
}

export const accountSupportsModelSelection = (account: UiAccountProfile | null): boolean => {
	if (!account) {
		return true
	}
	return account.type !== "Ely.by"
}
