import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { newsFeedQueryOptions } from "@/features/news/api/newsApi"
import NewsPage from "@/features/news/NewsPage"
import { prefetchQuery } from "@/shared/api/queryClient"

const newsSearchSchema = z.object({
	query: z.string().optional().catch(undefined),
	filter: z.enum(["all", "releases", "snapshots", "blogs"]).optional().catch(undefined),
	details: z.string().optional().catch(undefined),
	articleId: z.string().optional().catch(undefined),
})

export type NewsRouteSearch = z.infer<typeof newsSearchSchema>

export const Route = createFileRoute("/news")({
	validateSearch: newsSearchSchema,
	loader: ({ context }) => {
		prefetchQuery(context.queryClient, newsFeedQueryOptions(false))
	},
	component: NewsPage,
})
