import { createFileRoute } from "@tanstack/react-router"
import RemoteAccessSettingsPage from "@/features/settings/RemoteAccessSettingsPage"

export const Route = createFileRoute("/settings/remote")({
	component: RemoteAccessSettingsPage,
})
