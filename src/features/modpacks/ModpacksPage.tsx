import ModpacksPageLayout from "@/features/modpacks/components/ModpacksPageLayout"
import ModpacksResults from "@/features/modpacks/components/ModpacksResults"
import ModpacksToolbar from "@/features/modpacks/components/ModpacksToolbar"

const ModpacksPage = () => {
	return (
		<ModpacksPageLayout>
			<ModpacksToolbar />
			<ModpacksResults />
		</ModpacksPageLayout>
	)
}

export default ModpacksPage
