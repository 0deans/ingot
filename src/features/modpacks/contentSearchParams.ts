import type { ContentSearchParams } from "@/features/modpacks/api/contentApi"
import type { ModpacksRouteSearch } from "@/features/modpacks/search"

export const MODPACKS_PAGE_SIZE = 24

export const buildContentSearchParams = (search: ModpacksRouteSearch): ContentSearchParams => {
	return {
		source: search.source ?? "all",
		projectType: search.category ?? "modpack",
		query: search.q ?? null,
		gameVersion: search.version ?? null,
		loader: search.loader ?? null,
		sort: search.sort ?? "downloads",
		page: (search.page ?? 1) - 1,
		pageSize: MODPACKS_PAGE_SIZE,
	}
}
