import { createFileRoute } from "@tanstack/react-router"
import {
	sharedSyncStatusQueryOptions,
	syncConflictQueryOptions,
} from "@/features/instance-detail/api/instanceSyncApi"
import { instanceVersionTransactionStatusQueryOptions } from "@/features/instance-detail/api/instanceVersionChangeApi"
import InstanceSettingsPage from "@/features/instance-detail/InstanceSettingsPage"
import {
	memorySettingsQueryOptions,
	syncSettingsQueryOptions,
	systemMemoryQueryOptions,
	windowSettingsQueryOptions,
} from "@/features/settings/api/settingsApi"
import { prefetchQuery } from "@/shared/api/queryClient"

const InstanceSettingsRouteComponent = () => {
	const { instanceId } = Route.useParams()

	return <InstanceSettingsPage key={instanceId} instanceId={instanceId} />
}

export const Route = createFileRoute("/instances/$instanceId/settings")({
	loader: ({ context, params }) => {
		const { queryClient } = context
		const { instanceId } = params

		prefetchQuery(queryClient, systemMemoryQueryOptions())
		prefetchQuery(queryClient, memorySettingsQueryOptions())
		prefetchQuery(queryClient, windowSettingsQueryOptions())
		prefetchQuery(queryClient, syncSettingsQueryOptions())
		prefetchQuery(queryClient, sharedSyncStatusQueryOptions())
		prefetchQuery(queryClient, syncConflictQueryOptions(instanceId))
		prefetchQuery(queryClient, instanceVersionTransactionStatusQueryOptions(instanceId))
	},
	component: InstanceSettingsRouteComponent,
})
