import { z } from "zod"
import { SERVER_CORES } from "@/features/servers/serverModel"

const serverId = z.string().trim().min(1).optional().catch(undefined)

const serverTab = z.enum(["overview", "console", "players", "map", "plugins", "settings"])

export type ServerTab = z.infer<typeof serverTab>

export const serverListSearchSchema = z.object({
	q: z.string().optional().catch(undefined),
	core: z
		.enum(["all", ...SERVER_CORES])
		.optional()
		.catch(undefined),
})

export const serversSearchSchema = serverListSearchSchema.extend({
	action: z.literal("new").optional().catch(undefined),
	server: serverId,
	tab: serverTab.optional().catch(undefined),
	delete: serverId,
})
