import type { InstanceConfig, UnifiedContentVersion } from "@/bindings"

export type Compatibility = "compatible" | "incompatible" | "unknown"

export const getDiscoveryLoaderFilter = (
	loader: InstanceConfig["loader"],
): "fabric" | "forge" | undefined => {
	if (loader === "fabric" || loader === "forge") {
		return loader
	}
	return undefined
}

export const getReleaseCompatibility = (
	instance: Pick<InstanceConfig, "gameVersion" | "loader">,
	version: Pick<UnifiedContentVersion, "gameVersions" | "loaders">,
	projectType: string,
): Compatibility => {
	if (
		projectType === "mod" &&
		!["fabric", "quilt", "forge", "neoforge"].includes(instance.loader)
	) {
		return "incompatible"
	}

	if (version.gameVersions.length === 0) {
		return "unknown"
	}

	const matchesGameVersion = version.gameVersions.some((gameVersion) => {
		return gameVersion.toLowerCase() === instance.gameVersion.toLowerCase()
	})
	if (!matchesGameVersion) {
		return "incompatible"
	}

	if (projectType !== "mod") {
		return "compatible"
	}
	if (version.loaders.length === 0) {
		return "unknown"
	}

	const matchesLoader = version.loaders.some((loader) => {
		const normalizedLoader = loader.toLowerCase()
		if (normalizedLoader === instance.loader) {
			return true
		}
		if (instance.loader === "quilt" && normalizedLoader === "fabric") {
			return true
		}
		return (
			instance.loader === "neoforge" &&
			normalizedLoader === "forge" &&
			instance.gameVersion === "1.20.1"
		)
	})

	if (matchesLoader) {
		return "compatible"
	}
	return "incompatible"
}
