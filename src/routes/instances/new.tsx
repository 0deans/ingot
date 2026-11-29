import { createFileRoute } from "@tanstack/react-router"
import { detectedLaunchersQueryOptions } from "@/features/instance-detail/api/instanceTransferApi"
import { gameVersionsQueryOptions } from "@/features/play/api/versionsApi"
import CreateInstancePage from "@/features/play/CreateInstancePage"
import { prefetchQuery } from "@/shared/api/queryClient"

export interface NewInstanceSearch {
	tab?: "create" | "import"
}

export const Route = createFileRoute("/instances/new")({
	validateSearch: (search: Record<string, unknown>): NewInstanceSearch => {
		const rawTab = search.tab
		if (rawTab === "import" || rawTab === "create") {
			return { tab: rawTab }
		}
		return {}
	},
	loader: ({ context }) => {
		const { queryClient } = context

		prefetchQuery(queryClient, gameVersionsQueryOptions())
		prefetchQuery(queryClient, detectedLaunchersQueryOptions())
	},
	component: CreateInstancePage,
})
