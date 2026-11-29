import { createFileRoute } from "@tanstack/react-router"
import { liveInstanceLogsQueryOptions } from "@/features/instance-detail/api/instanceLogsApi"
import InstanceLogsPage from "@/features/instance-detail/InstanceLogsPage"
import { prefetchQuery } from "@/shared/api/queryClient"

const InstanceLogsRouteComponent = () => {
	const { instanceId } = Route.useParams()
	return <InstanceLogsPage key={instanceId} instanceId={instanceId} />
}

export const Route = createFileRoute("/instances/$instanceId/logs")({
	loader: ({ context, params }) => {
		prefetchQuery(context.queryClient, liveInstanceLogsQueryOptions(params.instanceId))
	},
	component: InstanceLogsRouteComponent,
})
