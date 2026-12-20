import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import WorldsPage from "@/features/worlds/WorldsPage"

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
	component: WorldsPage,
})
