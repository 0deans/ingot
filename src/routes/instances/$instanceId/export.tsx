import { createFileRoute } from "@tanstack/react-router"
import { exportPreviewQueryOptions } from "@/features/instance-detail/api/instanceTransferApi"
import InstanceExportPage from "@/features/instance-detail/InstanceExportPage"
import { prefetchQuery } from "@/shared/api/queryClient"

const InstanceExportRouteComponent = () => {
	const { instanceId } = Route.useParams()

	return <InstanceExportPage key={instanceId} instanceId={instanceId} />
}

export const Route = createFileRoute("/instances/$instanceId/export")({
	loader: ({ context, params }) => {
		prefetchQuery(context.queryClient, exportPreviewQueryOptions(params.instanceId))
	},
	component: InstanceExportRouteComponent,
})
