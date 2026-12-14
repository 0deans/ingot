import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { instancesQueryOptions } from "@/features/play/api/instancesApi"
import PlayPage from "@/features/play/PlayPage"
import { isTagFilter, type TagFilter } from "@/features/play/types"
import { prefetchQuery } from "@/shared/api/queryClient"

const playSearchSchema = z.object({
	q: z.string().default("").catch(""),
	engine: z.enum(["all", "Java", "Horizon", "Bedrock"]).default("all").catch("all"),
	tag: z.custom<TagFilter>(isTagFilter).default("all").catch("all"),
	groupBy: z.enum(["group", "tag", "engine", "none"]).default("none").catch("none"),
})

export const Route = createFileRoute("/")({
	validateSearch: playSearchSchema,
	loader: ({ context }) => {
		prefetchQuery(context.queryClient, instancesQueryOptions())
	},
	component: PlayPage,
})
