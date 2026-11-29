import { createFileRoute } from "@tanstack/react-router"
import { instanceContentQueryOptions } from "@/features/instance-detail/api/instanceContentApi"
import { instanceVersionTransactionStatusQueryOptions } from "@/features/instance-detail/api/instanceVersionChangeApi"
import InstanceDetailLayout from "@/features/instance-detail/InstanceDetailLayout"
import { instancesQueryOptions, instanceWorldsQueryOptions } from "@/features/play/api/instancesApi"
import { prefetchQuery } from "@/shared/api/queryClient"

const InstanceDetailRouteComponent = () => {
	const { instanceId } = Route.useParams()
	return <InstanceDetailLayout instanceId={instanceId} />
}

export const Route = createFileRoute("/instances/$instanceId")({
	loader: ({ context, params }) => {
		const { queryClient } = context
		const { instanceId } = params

		prefetchQuery(queryClient, instancesQueryOptions())
		prefetchQuery(queryClient, instanceContentQueryOptions(instanceId, "mod"))
		prefetchQuery(queryClient, instanceWorldsQueryOptions(instanceId))
		prefetchQuery(queryClient, instanceVersionTransactionStatusQueryOptions(instanceId))
	},
	component: InstanceDetailRouteComponent,
})
