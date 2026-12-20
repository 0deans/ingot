import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import ScreenshotsPage from "@/features/screenshots/ScreenshotsPage"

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
	component: ScreenshotsPage,
})
