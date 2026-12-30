import { LockKeyhole } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { getServerAddonKind } from "@/features/servers/components/addons/addonModel"
import BedrockPackCatalog from "@/features/servers/components/addons/BedrockPackCatalog"
import InstalledBedrockPacks from "@/features/servers/components/addons/InstalledBedrockPacks"
import InstalledJavaAddons from "@/features/servers/components/addons/InstalledJavaAddons"
import JavaAddonCatalog from "@/features/servers/components/addons/JavaAddonCatalog"
import { SERVER_CORE_LABELS, type ServerRuntimeStatus } from "@/features/servers/serverModel"
import SegmentedControl from "@/shared/components/motion/SegmentedControl"

interface ServerAddonsPanelProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	view: AddonsView
	onViewChange: (view: AddonsView) => void
}

export type AddonsView = "installed" | "browse"

const ServerAddonsPanel = ({ server, status, view, onViewChange }: ServerAddonsPanelProps) => {
	const { t } = useTranslation()

	const kind = getServerAddonKind(server.core)
	const canChange = status === "stopped"
	if (kind === null) {
		return (
			<p className="rounded-xl border border-border bg-card/65 p-4 text-sm text-muted-foreground">
				{t("servers.addons.unsupported", {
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
		<section className="flex min-w-0 flex-col gap-3" aria-label={t("servers.addons.title")}>
			<div className="flex min-w-0 items-center">
				<SegmentedControl<AddonsView>
					className="w-full @lg:w-fit @max-lg:[&_[role=tab]]:min-w-fit @max-lg:[&_[role=tab]]:flex-1"
					value={view}
					onChange={onViewChange}
					options={[
						{
							value: "installed",
							label: t("servers.addons.installed"),
						},
						{ value: "browse", label: t("common.browse") },
					]}
				/>
			</div>
			{!canChange && view === "installed" && (
				<p className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
					<LockKeyhole aria-hidden className="size-4 shrink-0" />
					{t("servers.addons.requiresStopped")}
				</p>
			)}
			<div hidden={view !== "installed"}>
				<Installed
					serverId={server.id}
					canChange={canChange}
					onBrowse={() => {
						onViewChange("browse")
					}}
				/>
			</div>
			{catalog}
		</section>
	)
}

export default ServerAddonsPanel
