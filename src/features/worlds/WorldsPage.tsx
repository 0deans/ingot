import WorldsGridSection from "@/features/worlds/components/WorldsGridSection"
import WorldsHeader from "@/features/worlds/components/WorldsHeader"

const WorldsPage = () => {
	return (
		<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 pb-6">
			<WorldsHeader />
			<WorldsGridSection />
		</div>
	)
}

export default WorldsPage
