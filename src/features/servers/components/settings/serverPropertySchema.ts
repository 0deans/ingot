export type ServerPropertyControl =
	| { type: "boolean" }
	| {
			type: "number"
			min?: number
			max?: number
			unit?: string
			decimal?: boolean
			specialValue?: string
	  }
	| { type: "select"; options: { value: string }[] }
	| { type: "text"; placeholder?: boolean; format?: "sha1" | "uuid" | "json-object" }

export interface ServerPropertyDefinition {
	key: string
	control: ServerPropertyControl
	/** Used when the key isn't in the file yet */
	defaultValue: string
}

interface ServerPropertyGroup {
	id: string
	properties: ServerPropertyDefinition[]
}

const bool = { type: "boolean" } as const

const select = (...values: string[]): ServerPropertyControl => {
	const options = values.map((value) => {
		return { value }
	})
	return { type: "select", options }
}

const port = { type: "number", min: 1, max: 65535 } as const
const nonnegativeInteger = { type: "number", min: 0, max: 2147483647 } as const

const javaProperties = new Map<string, ServerPropertyControl>([
	["accepts-transfers", bool],
	["broadcast-console-to-ops", bool],
	["broadcast-rcon-to-ops", bool],
	["enable-code-of-conduct", bool],
	["enable-jmx-monitoring", bool],
	["enable-query", bool],
	["enable-rcon", bool],
	["log-ips", bool],
	["management-server-enabled", bool],
	["management-server-tls-enabled", bool],
	["prevent-proxy-connections", bool],
	["previews-chat", bool],
	["require-resource-pack", bool],
	["spawn-animals", bool],
	["spawn-monsters", bool],
	["spawn-npcs", bool],
	["sync-chunk-writes", bool],
	["use-native-transport", bool],
	["function-permission-level", { type: "number", min: 1, max: 4 }],
	["chat-spam-threshold-seconds", nonnegativeInteger],
	["command-spam-threshold-seconds", nonnegativeInteger],
	["management-server-port", { type: "number", min: 0, max: 65535 }],
	["max-chained-neighbor-updates", { type: "number", min: -2147483648, max: 2147483647 }],
	["pause-when-empty-seconds", { type: "number", min: -2147483648, max: 2147483647, unit: "s" }],
	["query.port", port],
	["rate-limit", nonnegativeInteger],
	["region-file-compression", select("deflate", "lz4", "none")],
	["rcon.port", port],
	["status-heartbeat-interval", { ...nonnegativeInteger, unit: "s" }],
	["text-filtering-version", nonnegativeInteger],
	["generator-settings", { type: "text", format: "json-object" }],
	["resource-pack-id", { type: "text", format: "uuid" }],
	["resource-pack-sha1", { type: "text", format: "sha1" }],
])

const bedrockProperties = new Map<string, ServerPropertyControl>([
	["allow-inbound-script-debugging", bool],
	["allow-outbound-script-debugging", bool],
	["content-log-file-enabled", bool],
	["block-network-ids-are-hashes", bool],
	["client-side-chunk-generation-enabled", bool],
	["diagnostics-capture-auto-start", bool],
	["disable-client-vibrant-visuals", bool],
	["disable-custom-skins", bool],
	["disable-player-interaction", bool],
	["enable-lan-visibility", bool],
	["script-watchdog-enable", bool],
	["script-watchdog-enable-exception-handling", bool],
	["script-watchdog-enable-shutdown", bool],
	["script-watchdog-hang-exception", bool],
	["server-authoritative-block-breaking", bool],
	["server-authoritative-dismount-strict", bool],
	["server-authoritative-entity-interactions-strict", bool],
	["server-authoritative-movement-strict", bool],
	["texturepack-required", bool],
	["chat-restriction", select("None", "Dropped", "Disabled")],
	["compression-algorithm", select("zlib", "snappy")],
	["compression-threshold", { type: "number", min: 0, max: 65535, unit: "bytes" }],
	["default-player-permission-level", select("visitor", "member", "operator")],
	["diagnostics-capture-max-files", nonnegativeInteger],
	["diagnostics-capture-max-file-size", { type: "number", min: 1, unit: "bytes" }],
	["force-inbound-debug-port", port],
	["max-threads", nonnegativeInteger],
	["player-idle-timeout", { type: "number", min: 0, unit: "min" }],
	["player-movement-action-direction-threshold", { type: "number", decimal: true, min: 0, max: 1 }],
	["player-position-acceptance-threshold", { type: "number", decimal: true, min: 0 }],
	["script-debugger-auto-attach", select("disabled", "connect", "listen")],
	["script-debugger-auto-attach-timeout", nonnegativeInteger],
	["script-watchdog-hang-threshold", { type: "number", min: 1, unit: "ms" }],
	["script-watchdog-memory-limit", { type: "number", min: 0, max: 2000, unit: "MB" }],
	["script-watchdog-memory-warning", { type: "number", min: 0, max: 2000, unit: "MB" }],
	["script-watchdog-slow-threshold", { type: "number", min: 1, unit: "ms" }],
	["script-watchdog-spike-threshold", { type: "number", min: 1, unit: "ms" }],
	[
		"server-build-radius-ratio",
		{ type: "number", decimal: true, min: 0, max: 1, specialValue: "Disabled" },
	],
	["server-portv6", port],
	["tick-distance", { type: "number", min: 4, max: 12, unit: "chunks" }],
	["view-distance", { type: "number", min: 5, unit: "chunks" }],
])

export const getAdditionalServerPropertyControl = (key: string, isBedrock: boolean) => {
	const properties = isBedrock ? bedrockProperties : javaProperties
	return properties.get(key)
}

export const SERVER_PROPERTY_CATEGORIES = [
	{
		id: "presentation",
		title: "Server listing",
		keys: [
			"motd",
			"server-name",
			"enable-status",
			"hide-online-players",
			"bug-report-link",
			"enable-code-of-conduct",
		],
	},
	{
		id: "players",
		title: "Players and access",
		keys: [
			"max-players",
			"online-mode",
			"white-list",
			"enforce-whitelist",
			"allow-list",
			"enforce-secure-profile",
			"player-idle-timeout",
			"op-permission-level",
			"chat-restriction",
			"disable-player-interaction",
			"default-player-permission-level",
			"log-ips",
			"chat-spam-threshold-seconds",
			"command-spam-threshold-seconds",
			"text-filtering-config",
			"text-filtering-version",
		],
	},
	{
		id: "gameplay",
		title: "Gameplay",
		keys: [
			"gamemode",
			"difficulty",
			"force-gamemode",
			"hardcore",
			"pvp",
			"allow-flight",
			"spawn-protection",
			"spawn-monsters",
			"spawn-animals",
			"spawn-npcs",
			"enable-command-block",
			"function-permission-level",
		],
	},
	{
		id: "world",
		title: "World",
		keys: [
			"level-name",
			"level-seed",
			"level-type",
			"generate-structures",
			"allow-nether",
			"max-world-size",
			"generator-settings",
		],
	},
	{
		id: "performance",
		title: "Performance",
		keys: [
			"view-distance",
			"simulation-distance",
			"tick-distance",
			"max-threads",
			"pause-when-empty-seconds",
			"region-file-compression",
			"sync-chunk-writes",
			"max-tick-time",
			"entity-broadcast-range-percentage",
			"max-chained-neighbor-updates",
		],
	},
	{
		id: "resourcePacks",
		title: "Resource packs",
		keys: [
			"resource-pack",
			"require-resource-pack",
			"texturepack-required",
			"resource-pack-prompt",
			"resource-pack-id",
			"resource-pack-sha1",
			"initial-enabled-packs",
			"initial-disabled-packs",
		],
	},
	{
		id: "network",
		title: "Network",
		keys: [
			"server-portv6",
			"enable-lan-visibility",
			"accepts-transfers",
			"prevent-proxy-connections",
			"network-compression-threshold",
			"compression-threshold",
			"compression-algorithm",
			"use-native-transport",
			"rate-limit",
		],
	},
	{
		id: "remoteAccess",
		title: "Remote access",
		keys: [
			"enable-query",
			"query.port",
			"enable-rcon",
			"rcon.port",
			"rcon.password",
			"broadcast-rcon-to-ops",
			"broadcast-console-to-ops",
			"enable-jmx-monitoring",
			"management-server-enabled",
			"management-server-host",
			"management-server-port",
			"management-server-secret",
			"management-server-allowed-origins",
			"management-server-tls-enabled",
			"management-server-tls-keystore",
			"management-server-tls-keystore-password",
			"status-heartbeat-interval",
		],
	},
	{
		id: "scripting",
		title: "Scripting and diagnostics",
		keys: [
			"content-log-file-enabled",
			"script-watchdog-enable",
			"script-watchdog-enable-exception-handling",
			"script-watchdog-enable-shutdown",
			"script-watchdog-hang-exception",
			"script-watchdog-hang-threshold",
			"script-watchdog-spike-threshold",
			"script-watchdog-slow-threshold",
			"script-watchdog-memory-warning",
			"script-watchdog-memory-limit",
			"allow-inbound-script-debugging",
			"allow-outbound-script-debugging",
			"script-debugger-auto-attach",
			"script-debugger-auto-attach-connect-address",
			"force-inbound-debug-port",
			"script-debugger-auto-attach-timeout",
			"script-debugger-passcode",
			"diagnostics-capture-auto-start",
			"diagnostics-capture-max-files",
			"diagnostics-capture-max-file-size",
		],
	},
]

export const SERVER_PROPERTY_GROUPS: ServerPropertyGroup[] = [
	{
		id: "gameplay",
		properties: [
			{
				key: "gamemode",
				defaultValue: "survival",
				control: {
					type: "select",
					options: [
						{ value: "survival" },
						{ value: "creative" },
						{ value: "adventure" },
						{ value: "spectator" },
					],
				},
			},
			{
				key: "difficulty",
				defaultValue: "easy",
				control: {
					type: "select",
					options: [
						{ value: "peaceful" },
						{ value: "easy" },
						{ value: "normal" },
						{ value: "hard" },
					],
				},
			},
			{
				key: "force-gamemode",
				defaultValue: "false",
				control: bool,
			},
			{
				key: "hardcore",
				defaultValue: "false",
				control: bool,
			},
			{
				key: "pvp",
				defaultValue: "true",
				control: bool,
			},
			{
				key: "allow-flight",
				defaultValue: "false",
				control: bool,
			},
			{
				key: "spawn-protection",
				defaultValue: "16",
				control: { type: "number", min: 0, max: 256, unit: "blocks" },
			},
		],
	},
	{
		id: "players",
		properties: [
			{
				key: "max-players",
				defaultValue: "20",
				control: { type: "number", min: 1, max: 1000 },
			},
			{
				key: "online-mode",
				defaultValue: "true",
				control: bool,
			},
			{ key: "white-list", defaultValue: "false", control: bool },
			{ key: "enforce-whitelist", defaultValue: "false", control: bool },
			{ key: "allow-list", defaultValue: "false", control: bool },
			{
				key: "player-idle-timeout",
				defaultValue: "0",
				control: { type: "number", min: 0, max: 1440, unit: "min" },
			},
			{
				key: "op-permission-level",
				defaultValue: "4",
				control: { type: "number", min: 1, max: 4 },
			},
			{
				key: "hide-online-players",
				defaultValue: "false",
				control: bool,
			},
			{
				key: "enforce-secure-profile",
				defaultValue: "true",
				control: bool,
			},
		],
	},
	{
		id: "world",
		properties: [
			{
				key: "view-distance",
				defaultValue: "10",
				control: { type: "number", min: 2, max: 32, unit: "chunks" },
			},
			{
				key: "simulation-distance",
				defaultValue: "10",
				control: { type: "number", min: 2, max: 32, unit: "chunks" },
			},
			{
				key: "level-seed",
				defaultValue: "",
				control: { type: "text", placeholder: true },
			},
			{
				key: "level-type",
				defaultValue: "minecraft:normal",
				control: {
					type: "select",
					options: [
						{ value: "minecraft:normal" },
						{ value: "minecraft:flat" },
						{ value: "minecraft:large_biomes" },
						{ value: "minecraft:amplified" },
					],
				},
			},
			{
				key: "generate-structures",
				defaultValue: "true",
				control: bool,
			},
			{
				key: "allow-nether",
				defaultValue: "true",
				control: bool,
			},
			{
				key: "max-world-size",
				defaultValue: "29999984",
				control: { type: "number", min: 1, max: 29999984, unit: "blocks" },
			},
		],
	},
	{
		id: "network",
		properties: [
			{
				key: "server-port",
				defaultValue: "25565",
				control: { type: "number", min: 1024, max: 65535 },
			},
			{
				key: "enable-status",
				defaultValue: "true",
				control: bool,
			},
			{
				key: "network-compression-threshold",
				defaultValue: "256",
				control: { type: "number", min: -1, max: 65536, unit: "bytes" },
			},
		],
	},
	{
		id: "advanced",
		properties: [
			{
				key: "enable-command-block",
				defaultValue: "false",
				control: bool,
			},
			{
				key: "sync-chunk-writes",
				defaultValue: "true",
				control: bool,
			},
			{
				key: "max-tick-time",
				defaultValue: "60000",
				control: { type: "number", min: -1, unit: "ms" },
			},
			{
				key: "entity-broadcast-range-percentage",
				defaultValue: "100",
				control: { type: "number", min: 10, max: 1000, unit: "%" },
			},
		],
	},
]
