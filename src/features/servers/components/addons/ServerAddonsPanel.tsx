import { LockKeyhole } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { getServerAddonKind } from "@/features/servers/components/addons/addonModel"
import BedrockPackCatalog from "@/features/servers/components/addons/BedrockPackCatalog"
import InstalledBedrockPacks from "@/features/servers/components/addons/InstalledBedrockPacks"
import InstalledJavaAddons from "@/features/servers/components/addons/InstalledJavaAddons"
import JavaAddonCatalog from "@/features/servers/components/addons/JavaAddonCatalog"
import { SERVER_CORE_LABELS, type ServerRuntimeStatus } from "@/features/servers/serverModel"

interface ServerAddonsPanelProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	view: AddonsView
	onBrowse: () => void
}

export type AddonsView = "installed" | "browse"

const ServerAddonsPanel = ({ server, status, view, onBrowse }: ServerAddonsPanelProps) => {
	const { t } = useTranslation()

	const kind = getServerAddonKind(server.core)
	const canChange = status === "stopped"
	if (kind === null) {
		return (
			<p className="rounded-xl border border-border bg-card/65 p-4 text-sm text-muted-foreground">
				{t("servers.addons.unsupported", {
					defaultValue: "{{core}} does not support managed add-ons.",
					core: SERVER_CORE_LABELS[server.core],
				})}
			</p>
		)
	}

	const Installed = kind === "packs" ? InstalledBedrockPacks : InstalledJavaAddons
	let catalog = null
	if (view === "browse") {
		if (kind === "packs") {
			catalog = <BedrockPackCatalog serverId={server.id} canChange={canChange} />
		} else {
			catalog = <JavaAddonCatalog server={server} canChange={canChange} />
		}
	}

	return (
		<section
			className="flex min-w-0 flex-col gap-3"
			aria-label={t("servers.addons.title", { defaultValue: "Server add-ons" })}
		>
			{!canChange && view === "installed" && (
				<p className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
					<LockKeyhole aria-hidden className="size-4 shrink-0" />
					{t("servers.addons.requiresStopped", {
						defaultValue: "The server must be stopped before you can change add-ons.",
					})}
				</p>
			)}
			<div hidden={view !== "installed"}>
				<Installed serverId={server.id} canChange={canChange} onBrowse={onBrowse} />
			</div>
			{catalog}
		</section>
	)
}

export default ServerAddonsPanel
