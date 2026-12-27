import type { NewsArticle, PatchNoteSummary } from "@/bindings"
import { formatDate } from "@/shared/i18n/formatters"

export type NewsFilterCategory = "all" | "releases" | "snapshots" | "blogs"

export const isReleasePatchNote = (note: PatchNoteSummary): boolean => {
	return note.patchType.toLowerCase() === "release"
}

export const isSnapshotPatchNote = (note: PatchNoteSummary): boolean => {
	return note.patchType.toLowerCase() === "snapshot"
}

export const filterPatchNotes = (
	patchNotes: readonly PatchNoteSummary[],
	filter: NewsFilterCategory,
	searchQuery: string,
): PatchNoteSummary[] => {
	if (filter === "blogs") {
		return []
	}

	const normalizedQuery = searchQuery.trim().toLowerCase()

	return patchNotes.filter((note) => {
		if (filter === "releases" && !isReleasePatchNote(note)) {
			return false
		}
		if (filter === "snapshots" && !isSnapshotPatchNote(note)) {
			return false
		}
		if (normalizedQuery.length === 0) {
			return true
		}

		const titleMatches = note.title.toLowerCase().includes(normalizedQuery)
		const versionMatches = note.version.toLowerCase().includes(normalizedQuery)
		const textMatches = note.shortText.toLowerCase().includes(normalizedQuery)
		return titleMatches || versionMatches || textMatches
	})
}

export const filterNewsArticles = (
	articles: readonly NewsArticle[],
	filter: NewsFilterCategory,
	searchQuery: string,
): NewsArticle[] => {
	if (filter === "releases" || filter === "snapshots") {
		return []
	}

	const normalizedQuery = searchQuery.trim().toLowerCase()

	return articles.filter((article) => {
		if (normalizedQuery.length === 0) {
			return true
		}

		const titleMatches = article.title.toLowerCase().includes(normalizedQuery)
		const categoryMatches = article.category.toLowerCase().includes(normalizedQuery)
		const tagMatches = article.tag ? article.tag.toLowerCase().includes(normalizedQuery) : false
		const textMatches = article.text.toLowerCase().includes(normalizedQuery)
		return titleMatches || categoryMatches || tagMatches || textMatches
	})
}

export const getMinecraftNetArticleUrl = (title: string, version: string): string => {
	const rawSlug = title.trim().length > 0 ? title : `minecraft-java-edition-${version}`
	const slug = rawSlug
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
	return `https://www.minecraft.net/article/${slug}`
}

export const formatNewsDate = (rawDate: string, locale?: string): string => {
	return formatDate(rawDate, locale, {
		year: "numeric",
		month: "short",
		day: "numeric",
	})
}
