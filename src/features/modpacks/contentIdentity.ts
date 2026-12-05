export const resolveLegacyContentId = (
	value: string,
): { source: string; projectId: string } | null => {
	const separator = value.indexOf(":")
	if (separator < 1) {
		return null
	}

	const prefix = value.slice(0, separator).toLowerCase()
	const projectId = value.slice(separator + 1)
	if (!projectId) {
		return null
	}

	switch (prefix) {
		case "mr":
		case "modrinth":
			return { source: "modrinth", projectId }
		case "cf":
		case "curseforge":
			return { source: "curseforge", projectId }
		case "ftb":
			return { source: "ftb", projectId }
		case "technic":
			return { source: "technic", projectId }
		case "atl":
		case "atlauncher":
			return { source: "atlauncher", projectId }
		default:
			return null
	}
}
