import type React from "react"
import type { ModLoaderType, ServerCoreType } from "@/bindings"
import { cn } from "@/shared/lib/utils"

export interface LoaderIconProps extends React.ImgHTMLAttributes<HTMLImageElement> {
	loader: ModLoaderType | ServerCoreType | string
	size?: number | string
}

const LOADER_ASSET_MAP: Record<string, { src: string; alt: string }> = {
	vanilla: { src: "/loaders/vanilla.svg", alt: "Minecraft Vanilla" },
	fabric: { src: "/loaders/fabric.svg", alt: "Fabric" },
	forge: { src: "/loaders/forge.png", alt: "Minecraft Forge" },
	neoforge: { src: "/loaders/neoforge.svg", alt: "NeoForge" },
	quilt: { src: "/loaders/quilt.svg", alt: "Quilt" },
	paper: { src: "/loaders/paper.svg", alt: "Paper" },
	purpur: { src: "/loaders/purpur.svg", alt: "Purpur" },
	folia: { src: "/loaders/folia.svg", alt: "Folia" },
	pumpkin: { src: "/loaders/pumpkin.png", alt: "PumpkinMC" },
	bedrock: { src: "/loaders/bedrock.svg", alt: "Bedrock Edition" },
	horizon: { src: "/loaders/horizon.svg", alt: "Horizon" },
}

export const getLoaderIconAsset = (loader: string) => {
	return LOADER_ASSET_MAP[loader.toLowerCase()] ?? LOADER_ASSET_MAP.vanilla
}

export const LoaderIcon = ({
	loader,
	size = 20,
	className,
	alt,
	style,
	...props
}: LoaderIconProps) => {
	const normalized = String(loader).toLowerCase()
	const asset = getLoaderIconAsset(normalized)
	const dimension = typeof size === "number" ? `${size}px` : size

	return (
		<img
			src={asset.src}
			alt={alt ?? asset.alt}
			className={cn(
				"shrink-0 object-contain select-none",
				normalized === "pumpkin" && "[image-rendering:pixelated]",
				(normalized === "paper" || normalized === "folia") && "invert dark:invert-0",
				className,
			)}
			style={{
				width: dimension,
				height: dimension,
				...style,
			}}
			draggable={false}
			{...props}
		/>
	)
}

export default LoaderIcon
