import { z } from "zod"
import { SERVER_CORES } from "@/features/servers/serverModel"

const serverId = z.string().trim().min(1).optional().catch(undefined)
const peerId = z.string().trim().min(1).optional().catch(undefined)
const serverSource = z.enum(["local", "remote"]).optional().catch(undefined)

const serverTab = z.enum(["overview", "console", "players", "map", "plugins", "settings"])

export type ServerTab = z.infer<typeof serverTab>
export type ServerSource = z.infer<typeof serverSource>

export const serverListSearchSchema = z.object({
	q: z.string().optional().catch(undefined),
	core: z
		.enum(["all", ...SERVER_CORES])
		.optional()
		.catch(undefined),
})

export const serversSearchSchema = serverListSearchSchema.extend({
	action: z.literal("new").optional().catch(undefined),
	source: serverSource,
	peer: peerId,
	server: serverId,
	tab: serverTab.optional().catch(undefined),
	delete: serverId,
})

export type ServersSearch = z.infer<typeof serversSearchSchema>

export type ResolvedServerSelection =
	| { source: "local"; serverId: string }
	| { source: "remote"; peerId: string; serverId: string }
	| { source: "invalidRemote"; peerId?: string; serverId?: string }

export const resolveServerSelection = (search: ServersSearch): ResolvedServerSelection | null => {
	if (search.source === "remote") {
		if (search.peer !== undefined && search.server !== undefined) {
			return { source: "remote", peerId: search.peer, serverId: search.server }
		}
		return { source: "invalidRemote", peerId: search.peer, serverId: search.server }
	}

	if (search.peer !== undefined) {
		return { source: "invalidRemote", peerId: search.peer, serverId: search.server }
	}

	const localId = search.server ?? search.delete
	if (localId !== undefined) {
		return { source: "local", serverId: localId }
	}

	return null
}
