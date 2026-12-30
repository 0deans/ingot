import { describe, expect, it } from "vitest"
import type { NewsArticle, PatchNoteSummary } from "@/bindings"
import {
	filterNewsArticles,
	filterPatchNotes,
	getMinecraftNetArticleUrl,
} from "@/features/news/newsModel"

const PATCH_NOTES: PatchNoteSummary[] = [
	{
		id: "p1",
		title: "Minecraft: Java Edition 1.21.4",
		version: "1.21.4",
		patchType: "release",
		date: "2024-12-03T00:00:00Z",
		shortText: "The Garden Awakens drop.",
		imageUrl: null,
		contentPath: "javaPatchNotes/1-21-4.json",
	},
	{
		id: "p2",
		title: "Minecraft Snapshot 25w14a",
		version: "25w14a",
		patchType: "snapshot",
		date: "2025-04-02T00:00:00Z",
		shortText: "Testing new features.",
		imageUrl: null,
		contentPath: "javaPatchNotes/25w14a.json",
	},
]

const ARTICLES: NewsArticle[] = [
	{
		id: "a1",
		title: "Spring to Life Drop",
		tag: "Deep Dives",
		category: "News",
		date: "2025-03-25T00:00:00Z",
		text: "Explore warm and cold mob variants.",
		imageUrl: null,
		readMoreUrl: "https://www.minecraft.net/article/spring-to-life",
		newsTypes: ["News page"],
	},
]

describe("newsModel", () => {
	it("filters patch notes by category and search query", () => {
		expect(filterPatchNotes(PATCH_NOTES, "all", "")).toHaveLength(2)
		expect(filterPatchNotes(PATCH_NOTES, "releases", "")).toHaveLength(1)
		expect(filterPatchNotes(PATCH_NOTES, "snapshots", "")).toHaveLength(1)
		expect(filterPatchNotes(PATCH_NOTES, "blogs", "")).toHaveLength(0)
		expect(filterPatchNotes(PATCH_NOTES, "all", "25w14a")).toHaveLength(1)
	})

	it("filters articles by category and search query", () => {
		expect(filterNewsArticles(ARTICLES, "all", "")).toHaveLength(1)
		expect(filterNewsArticles(ARTICLES, "blogs", "spring")).toHaveLength(1)
		expect(filterNewsArticles(ARTICLES, "releases", "")).toHaveLength(0)
		expect(filterNewsArticles(ARTICLES, "snapshots", "")).toHaveLength(0)
	})

	it("builds a minecraft.net article slug URL", () => {
		expect(getMinecraftNetArticleUrl("Minecraft: Java Edition 1.21.4", "1.21.4")).toBe(
			"https://www.minecraft.net/article/minecraft-java-edition-1-21-4",
		)
	})
})
