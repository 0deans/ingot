import { useState } from "react"
import type { ModLoaderType, ServerCoreType } from "@/bindings"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import { cn } from "@/shared/lib/utils"

export interface InstanceIconProps {
	icon?: string | null
	loader: ModLoaderType | ServerCoreType | string
	size?: number | string
	className?: string
}

export const InstanceIcon = ({ icon, loader, size = 22, className }: InstanceIconProps) => {
	const trimmed = icon?.trim() ?? ""
	const dimension = typeof size === "number" ? `${size}px` : size
	const [failedSrc, setFailedSrc] = useState<string | null>(null)

	if (trimmed.startsWith("preset:")) {
		const presetLoader = trimmed.slice("preset:".length).trim()
		if (presetLoader) {
			return <LoaderIcon loader={presetLoader} size={size} className={className} />
		}
	}

	if (trimmed.startsWith("loader:")) {
		const customLoader = trimmed.slice("loader:".length).trim()
		if (customLoader) {
			return <LoaderIcon loader={customLoader} size={size} className={className} />
		}
	}

	const isImageSrc =
		trimmed.startsWith("data:image/") ||
		trimmed.startsWith("http://") ||
		trimmed.startsWith("https://") ||
		trimmed.startsWith("/")

	if (isImageSrc && failedSrc !== trimmed) {
		return (
			<img
				src={trimmed}
				alt=""
				onError={() => {
					setFailedSrc(trimmed)
				}}
				className={cn("shrink-0 rounded-[22%] object-cover select-none", className)}
				style={{
					width: dimension,
					height: dimension,
				}}
				draggable={false}
			/>
		)
	}

	return <LoaderIcon loader={loader} size={size} className={className} />
}

export default InstanceIcon
