import { createFileRoute, Outlet, useMatch } from "@tanstack/react-router"
import { serversQueryOptions } from "@/features/servers/api/serversApi"
import ServersPage from "@/features/servers/ServersPage"
import { serversSearchSchema } from "@/features/servers/serversSearch"
import { prefetchQuery } from "@/shared/api/queryClient"

const ServersRoute = () => {
	const creation = useMatch({ from: "/servers/new", shouldThrow: false })
	if (creation) {
		return <Outlet />
	}
	return <ServersPage />
}

export const Route = createFileRoute("/servers")({
	validateSearch: serversSearchSchema,
	loader: ({ context }) => {
		prefetchQuery(context.queryClient, serversQueryOptions())
	},
	component: ServersRoute,
})
