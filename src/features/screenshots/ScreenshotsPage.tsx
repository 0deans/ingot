import ScreenshotsGallerySection from "@/features/screenshots/components/ScreenshotsGallerySection"
import ScreenshotsHeader from "@/features/screenshots/components/ScreenshotsHeader"

const ScreenshotsPage = () => {
	return (
		<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 pb-6">
			<ScreenshotsHeader />
			<ScreenshotsGallerySection />
		</div>
	)
}

export default ScreenshotsPage
