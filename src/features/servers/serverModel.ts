import type { ServerConfig, ServerCoreType, ServerStatus } from "@/bindings"

export const SERVER_CORES = [
	"paper",
	"purpur",
	"fabric",
	"vanilla",
	"folia",
	"pumpkin",
	"neoforge",
	"forge",
	"quilt",
	"bedrock",
] as const satisfies readonly ServerCoreType[]

export const SERVER_CORE_LABELS: Record<ServerCoreType, string> = {
	paper: "Paper",
	purpur: "Purpur",
	fabric: "Fabric",
	vanilla: "Vanilla",
	folia: "Folia",
	pumpkin: "Pumpkin",
	neoforge: "NeoForge",
	forge: "Forge",
	quilt: "Quilt",
	bedrock: "Bedrock",
}

export const isNativeServerCore = (core: ServerCoreType): boolean => {
	return core === "pumpkin" || core === "bedrock"
}

export const filterServers = (
	servers: readonly ServerConfig[],
	query: string,
	core: ServerCoreType | "all",
) => {
	const normalizedQuery = query.trim().toLowerCase()

	return servers.filter((server) => {
		if (core !== "all" && server.core !== core) {
			return false
		}

		const name = server.name.toLowerCase()
		const coreName = SERVER_CORE_LABELS[server.core].toLowerCase()
		return (
			name.includes(normalizedQuery) ||
			coreName.includes(normalizedQuery) ||
			server.gameVersion.toLowerCase().includes(normalizedQuery)
		)
	})
}

export const getLocalServerAddress = (port: number): string => {
	return `127.0.0.1:${port}`
}

export type ServerRuntimeStatus = ServerStatus | "busy" | "leftover" | "unknown"
