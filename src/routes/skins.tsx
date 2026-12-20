import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import SkinsPage from "@/features/skins/SkinsPage"

const skinsSearchSchema = z.object({
	tab: z.enum(["catalog", "my-skins", "upload"]).optional().catch(undefined),
	q: z.string().optional().catch(undefined),
	sort: z.enum(["wearers", "latest", "views", "cubes"]).optional().catch(undefined),
	model: z.enum(["any", "classic", "slim"]).optional().catch(undefined),
	page: z.coerce.number().int().min(1).optional().catch(undefined),
	skin: z.string().optional().catch(undefined),
})

export type SkinsRouteSearch = z.infer<typeof skinsSearchSchema>

export const Route = createFileRoute("/skins")({
	validateSearch: skinsSearchSchema,
	component: SkinsPage,
})
