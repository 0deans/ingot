import { createFileRoute } from "@tanstack/react-router"
import { serversQueryOptions } from "@/features/servers/api/serversApi"
import CreateServerPage from "@/features/servers/CreateServerPage"
import { serverListSearchSchema } from "@/features/servers/serversSearch"
import { prefetchQuery } from "@/shared/api/queryClient"

export const Route = createFileRoute("/servers/new")({
	validateSearch: serverListSearchSchema,
	loader: ({ context }) => {
		prefetchQuery(context.queryClient, serversQueryOptions())
	},
	component: CreateServerPage,
})
