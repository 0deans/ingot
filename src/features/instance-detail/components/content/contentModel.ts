import type { TFunction } from "i18next"
import type { ContentCategory, InstalledContent } from "@/bindings"
import type { PreparedContentItem } from "@/features/instance-detail/components/content/ContentItemRow"
import { formatBytes } from "@/shared/lib/formatBytes"

export type StateFilter = "all" | "enabled" | "disabled"

export const VIRTUALIZATION_THRESHOLD = 20

const MINECRAFT_FORMAT_REGEX = /\u00A7[0-9a-fk-orx]/gi

export const stripMinecraftFormatting = (text: string): string => {
	return text.replace(MINECRAFT_FORMAT_REGEX, "").replace(/\s+/g, " ").trim()
}

export const prepareContentItems = (items: InstalledContent[]): PreparedContentItem[] => {
	return items.map((item) => {
		const rawName = item.metadata.name ?? item.fileName
		const displayName = stripMinecraftFormatting(rawName) || item.fileName
		const cleanDescription = item.metadata.description
			? stripMinecraftFormatting(item.metadata.description)
			: ""
		const authorsLabel = (item.metadata.authors ?? []).join(", ")
		const formattedSize = formatBytes(item.sizeBytes)
		const searchHaystack = `${displayName} ${item.fileName} ${authorsLabel}`.toLowerCase()
		return {
			item,
			displayName,
			cleanDescription,
			authorsLabel,
			formattedSize,
			searchHaystack,
		}
	})
}

export const filterContentItems = (
	items: PreparedContentItem[],
	stateFilter: StateFilter,
	searchQuery: string,
): PreparedContentItem[] => {
	const query = searchQuery.trim().toLowerCase()

	return items.filter((entry) => {
		if (stateFilter === "enabled" && entry.item.state !== "enabled") {
			return false
		}
		if (stateFilter === "disabled" && entry.item.state === "enabled") {
			return false
		}
		if (query.length === 0) {
			return true
		}
		return entry.searchHaystack.includes(query)
	})
}

export const toggleStringInSet = (prev: ReadonlySet<string>, value: string): Set<string> => {
	const next = new Set(prev)
	if (next.has(value)) {
		next.delete(value)
	} else {
		next.add(value)
	}
	return next
}

export const getCategoryEmptyCopy = (
	t: TFunction,
	category: ContentCategory,
): { label: string; title: string; description: string } => {
	switch (category) {
		case "mod": {
			return {
				label: t("instanceDetail.content.categories.mod"),
				title: t("instanceDetail.content.emptyByCategory.mod.title"),
				description: t(
					"instanceDetail.content.emptyByCategory.mod.description"),
			}
		}
		case "resourcePack": {
			return {
				label: t("instanceDetail.content.categories.resourcePack"),
				title: t(
					"instanceDetail.content.emptyByCategory.resourcePack.title"),
				description: t(
					"instanceDetail.content.emptyByCategory.resourcePack.description"),
			}
		}
		case "shaderPack": {
			return {
				label: t("instanceDetail.content.categories.shaderPack"),
				title: t(
					"instanceDetail.content.emptyByCategory.shaderPack.title"),
				description: t(
					"instanceDetail.content.emptyByCategory.shaderPack.description"),
			}
		}
		case "dataPack": {
			return {
				label: t("instanceDetail.content.categories.dataPack"),
				title: t(
					"instanceDetail.content.emptyByCategory.dataPack.title"),
				description: t(
					"instanceDetail.content.emptyByCategory.dataPack.description"),
			}
		}
	}
}
