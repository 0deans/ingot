import type { ServerCoreType } from "@/bindings"

export const getServerAddonKind = (core: ServerCoreType) => {
	switch (core) {
		case "bedrock":
			return "packs"
		case "fabric":
		case "forge":
		case "neoforge":
		case "quilt":
			return "mods"
		case "paper":
		case "purpur":
		case "folia":
			return "plugins"
		case "pumpkin":
		case "vanilla":
			return null
	}
}

export const supportsHangar = (core: ServerCoreType): boolean => {
	return core === "paper" || core === "purpur"
}

export const getAddonPageUrl = (value: string | null | undefined) => {
	if (!value) {
		return null
	}

	try {
		const url = new URL(value)
		if (url.protocol === "https:" && !url.username && !url.password) {
			return url.href
		}
	} catch {
		return null
	}

	return null
}
