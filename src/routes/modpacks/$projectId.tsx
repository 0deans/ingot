import { createFileRoute, Navigate } from "@tanstack/react-router"
import { resolveLegacyContentId } from "@/features/modpacks/contentIdentity"
import NotFoundView from "@/shared/components/errors/NotFoundView"

const LegacyModpackDetailRoute = () => {
	const { projectId } = Route.useParams()
	const identity = resolveLegacyContentId(projectId)
	if (!identity) {
		return <NotFoundView />
	}

	return <Navigate to="/modpacks/$source/$projectId" params={identity} replace />
}

export const Route = createFileRoute("/modpacks/$projectId")({
	component: LegacyModpackDetailRoute,
})
