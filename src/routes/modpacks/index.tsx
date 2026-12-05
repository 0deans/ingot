import { createFileRoute } from "@tanstack/react-router"
import ModpacksPage from "@/features/modpacks/ModpacksPage"
import { modpacksSearchSchema } from "@/features/modpacks/search"

export const Route = createFileRoute("/modpacks/")({
	validateSearch: modpacksSearchSchema,
	component: ModpacksPage,
})
