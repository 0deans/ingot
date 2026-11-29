import { createFileRoute } from "@tanstack/react-router"
import { instanceContentQueryOptions } from "@/features/instance-detail/api/instanceContentApi"
import InstanceContentPage from "@/features/instance-detail/InstanceContentPage"
import { prefetchQuery } from "@/shared/api/queryClient"

const InstanceModsRouteComponent = () => {
	const { instanceId } = Route.useParams()

	return <InstanceContentPage key={instanceId} instanceId={instanceId} />
}

export const Route = createFileRoute("/instances/$instanceId/mods")({
	loader: ({ context, params }) => {
		prefetchQuery(context.queryClient, instanceContentQueryOptions(params.instanceId, "mod"))
	},
	component: InstanceModsRouteComponent,
})
