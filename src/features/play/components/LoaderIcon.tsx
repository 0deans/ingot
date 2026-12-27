import type React from "react"
import { useTranslation } from "react-i18next"
import type { ModLoaderType, ServerCoreType } from "@/bindings"
import { cn } from "@/shared/lib/utils"

export interface LoaderIconProps extends React.ImgHTMLAttributes<HTMLImageElement> {
	loader: ModLoaderType | ServerCoreType | string
	size?: number | string
}

type LoaderAltKey =
	| "play.loaders.alt.vanilla"
	| "play.loaders.alt.fabric"
	| "play.loaders.alt.forge"
	| "play.loaders.alt.neoforge"
	| "play.loaders.alt.quilt"
	| "play.loaders.alt.bedrock"
	| "play.loaders.alt.horizon"

const LOADER_ASSET_MAP: Record<string, { src: string; alt: string; altKey?: LoaderAltKey }> = {
	vanilla: {
		src: "/loaders/vanilla.svg",
		alt: "Minecraft Vanilla",
		altKey: "play.loaders.alt.vanilla",
	},
	fabric: { src: "/loaders/fabric.svg", alt: "Fabric", altKey: "play.loaders.alt.fabric" },
	forge: { src: "/loaders/forge.png", alt: "Minecraft Forge", altKey: "play.loaders.alt.forge" },
	neoforge: { src: "/loaders/neoforge.svg", alt: "NeoForge", altKey: "play.loaders.alt.neoforge" },
	quilt: { src: "/loaders/quilt.svg", alt: "Quilt", altKey: "play.loaders.alt.quilt" },
	paper: { src: "/loaders/paper.svg", alt: "Paper" },
	purpur: { src: "/loaders/purpur.svg", alt: "Purpur" },
	folia: { src: "/loaders/folia.svg", alt: "Folia" },
	pumpkin: { src: "/loaders/pumpkin.png", alt: "PumpkinMC" },
	bedrock: {
		src: "/loaders/bedrock.svg",
		alt: "Bedrock Edition",
		altKey: "play.loaders.alt.bedrock",
	},
	horizon: { src: "/loaders/horizon.svg", alt: "Horizon", altKey: "play.loaders.alt.horizon" },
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
	const { t } = useTranslation()
	const normalized = String(loader).toLowerCase()
	const asset = getLoaderIconAsset(normalized)
	const dimension = typeof size === "number" ? `${size}px` : size
	const resolvedAlt = alt ?? (asset.altKey ? t(asset.altKey) : asset.alt)

	return (
		<img
			src={asset.src}
			alt={resolvedAlt}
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
