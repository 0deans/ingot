import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { instancesQueryOptions } from "@/features/play/api/instancesApi"
import { allWorldsQueryOptions } from "@/features/worlds/api/worldsApi"
import WorldsPage from "@/features/worlds/WorldsPage"
import { prefetchQuery } from "@/shared/api/queryClient"

const worldsSearchSchema = z.object({
	q: z.string().optional().catch(undefined),
	instance: z.string().optional().catch(undefined),
	sort: z
		.enum(["lastPlayed-desc", "lastPlayed-asc", "name-asc", "name-desc", "size-desc", "size-asc"])
		.optional()
		.catch(undefined),
	mode: z.enum(["all", "Survival", "Creative", "Hardcore"]).optional().catch(undefined),
})

export type WorldsRouteSearch = z.infer<typeof worldsSearchSchema>

export const Route = createFileRoute("/worlds")({
	validateSearch: worldsSearchSchema,
	loader: ({ context }) => {
		prefetchQuery(context.queryClient, allWorldsQueryOptions())
		prefetchQuery(context.queryClient, instancesQueryOptions())
	},
	component: WorldsPage,
})
