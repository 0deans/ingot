import { createFileRoute } from "@tanstack/react-router"
import InstanceWorldsTabPage from "@/features/instance-detail/InstanceWorldsTabPage"
import { instanceWorldsQueryOptions } from "@/features/play/api/instancesApi"
import { prefetchQuery } from "@/shared/api/queryClient"

const InstanceWorldsRouteComponent = () => {
	const { instanceId } = Route.useParams()

	return <InstanceWorldsTabPage key={instanceId} instanceId={instanceId} />
}

export const Route = createFileRoute("/instances/$instanceId/worlds")({
	loader: ({ context, params }) => {
		prefetchQuery(context.queryClient, instanceWorldsQueryOptions(params.instanceId))
	},
	component: InstanceWorldsRouteComponent,
})
