import { createFileRoute } from "@tanstack/react-router"
import { instanceVersionTransactionStatusQueryOptions } from "@/features/instance-detail/api/instanceVersionChangeApi"
import InstanceVersionPage from "@/features/instance-detail/InstanceVersionPage"
import { gameVersionsQueryOptions } from "@/features/play/api/versionsApi"
import { prefetchQuery } from "@/shared/api/queryClient"

const InstanceVersionRouteComponent = () => {
	const { instanceId } = Route.useParams()

	return <InstanceVersionPage key={instanceId} instanceId={instanceId} />
}

export const Route = createFileRoute("/instances/$instanceId/version")({
	loader: ({ context, params }) => {
		const { queryClient } = context
		const { instanceId } = params

		prefetchQuery(queryClient, gameVersionsQueryOptions())
		prefetchQuery(queryClient, instanceVersionTransactionStatusQueryOptions(instanceId))
	},
	component: InstanceVersionRouteComponent,
})
