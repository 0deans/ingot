import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { instancesQueryOptions } from "@/features/play/api/instancesApi"
import { allScreenshotsQueryOptions } from "@/features/screenshots/api/screenshotsApi"
import ScreenshotsPage from "@/features/screenshots/ScreenshotsPage"
import { prefetchQuery } from "@/shared/api/queryClient"

const screenshotsSearchSchema = z.object({
	q: z.string().optional().catch(undefined),
	instance: z.string().optional().catch(undefined),
	sort: z
		.enum(["date-desc", "date-asc", "name-asc", "name-desc", "size-desc", "size-asc"])
		.optional()
		.catch(undefined),
	lightbox: z.string().optional().catch(undefined),
})

export type ScreenshotsRouteSearch = z.infer<typeof screenshotsSearchSchema>

export const Route = createFileRoute("/screenshots")({
	validateSearch: screenshotsSearchSchema,
	loader: ({ context }) => {
		prefetchQuery(context.queryClient, allScreenshotsQueryOptions())
		prefetchQuery(context.queryClient, instancesQueryOptions())
	},
	component: ScreenshotsPage,
})
