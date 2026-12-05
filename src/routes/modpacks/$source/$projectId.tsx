import { createFileRoute } from "@tanstack/react-router"
import ModpackDetailPage from "@/features/modpacks/ModpackDetailPage"
import { modpacksSearchSchema } from "@/features/modpacks/search"

const ModpackDetailRoute = () => {
	const { source, projectId } = Route.useParams()
	return <ModpackDetailPage source={source} projectId={projectId} />
}

export const Route = createFileRoute("/modpacks/$source/$projectId")({
	validateSearch: modpacksSearchSchema,
	component: ModpackDetailRoute,
})
