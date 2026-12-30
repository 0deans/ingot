import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ContentScreenshot } from "@/bindings"
import ImageLightbox from "@/shared/components/ImageLightbox"

interface ModpackGalleryProps {
	screenshots: ContentScreenshot[]
	packName: string
}

const ModpackGallery = ({ screenshots, packName }: ModpackGalleryProps) => {
	const { t } = useTranslation()

	const [active, setActive] = useState<number | null>(null)

	const screenshot = active === null ? undefined : screenshots[active]
	const safeUrl = screenshot?.url.startsWith("https://") ? screenshot.url : null

	return (
		<section>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-2">
				{screenshots.map((image, index) => {
					return (
						<button
							type="button"
							key={`${image.url}:${index}`}
							onClick={() => {
								setActive(index)
							}}
						>
							<img
								src={image.url}
								alt={image.title ?? packName}
								loading="lazy"
								decoding="async"
								className="h-28 w-full rounded-xl object-cover"
							/>
						</button>
					)
				})}
			</div>

			<ImageLightbox
				url={safeUrl}
				alt={screenshot?.title ?? packName}
				index={active ?? 0}
				count={screenshots.length}
				footer={screenshot?.title}
				actions={
					safeUrl ? (
						<a
							href={safeUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="shrink-0 whitespace-nowrap"
						>
							{t("modpacks.openOriginal")}
						</a>
					) : null
				}
				onClose={() => {
					setActive(null)
				}}
				onPrevious={() => {
					setActive((previous) => {
						return previous === null
							? null
							: (previous + screenshots.length - 1) % screenshots.length
					})
				}}
				onNext={() => {
					setActive((previous) => {
						return previous === null ? null : (previous + 1) % screenshots.length
					})
				}}
			/>
		</section>
	)
}

export default ModpackGallery
