import { z } from "zod"

const UNIVERSAL_SOURCES = ["modrinth", "curseforge"] as const
export const contentSourceSchema = z.enum([...UNIVERSAL_SOURCES, "ftb", "technic", "atlauncher"])
export const contentCategorySchema = z.enum(["modpack", "mod", "resourcepack", "shader"])
export const contentLoaderSchema = z.enum(["fabric", "forge", "neoforge", "quilt"])
export const contentSortSchema = z.enum(["downloads", "relevance", "updated", "newest"])

const sourceFilterSchema = z.enum(["all", ...contentSourceSchema.options])
const UNIVERSAL_SOURCE_FILTERS = ["all", ...UNIVERSAL_SOURCES] as const

type ContentCategory = z.infer<typeof contentCategorySchema>
type ContentSourceFilter = z.infer<typeof sourceFilterSchema>

export const getContentSourceFilters = (
	category: ContentCategory,
): readonly ContentSourceFilter[] => {
	if (category === "modpack") {
		return sourceFilterSchema.options
	}
	return UNIVERSAL_SOURCE_FILTERS
}

const optionalText = z.string().trim().min(1).max(200).optional().catch(undefined)

const searchSchema = z.object({
	q: optionalText,
	category: contentCategorySchema.optional().catch(undefined),
	source: sourceFilterSchema.optional().catch(undefined),
	version: optionalText,
	loader: contentLoaderSchema.optional().catch(undefined),
	sort: contentSortSchema.optional().catch(undefined),
	page: z.coerce.number().int().min(1).max(178956971).optional().catch(undefined),
	instance: optionalText,
})

export const modpacksSearchSchema = searchSchema.transform((search) => {
	const category = search.category ?? "modpack"
	const sourceFilters = getContentSourceFilters(category)

	if (search.source !== undefined && !sourceFilters.includes(search.source)) {
		return { ...search, source: undefined }
	}

	return search
})

export type ModpacksRouteSearch = z.output<typeof modpacksSearchSchema>
