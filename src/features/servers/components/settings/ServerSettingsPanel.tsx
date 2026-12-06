import { ChevronDown, LockKeyhole } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import ServerVersionSettings from "@/features/servers/components/ServerVersionSettings"
import ServerConfigFilesSettings from "@/features/servers/components/settings/ServerConfigFilesSettings"
import ServerIconSettings from "@/features/servers/components/settings/ServerIconSettings"
import ServerIdentitySettings from "@/features/servers/components/settings/ServerIdentitySettings"
import ServerPropertiesSettings from "@/features/servers/components/settings/ServerPropertiesSettings"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { cn } from "@/shared/lib/utils"

interface ServerSettingsPanelProps {
	server: ServerConfig
	status: ServerRuntimeStatus
}

const ServerSettingsPanel = ({ server, status }: ServerSettingsPanelProps) => {
	const { t } = useTranslation()
	const [showFiles, setShowFiles] = useState(false)
	const [filesOpened, setFilesOpened] = useState(false)
	const editable = status === "stopped"
	let editHint: string = t("servers.settings.stopToEdit", {
		defaultValue: "Stop the server before editing its configuration.",
	})
	if (status === "sleeping") {
		editHint = t("servers.settings.sleepingToEdit", {
			defaultValue:
				"This server can still wake automatically. Use Stop above to unlock configuration editing.",
		})
	} else if (
		status === "unknown" ||
		status === "busy" ||
		status === "starting" ||
		status === "stopping"
	) {
		editHint = t("servers.settings.waitToEdit", {
			defaultValue:
				"Editing is available once the server is confirmed stopped. If status is unavailable, retry the status check.",
		})
	} else if (status === "leftover") {
		editHint = t("servers.settings.leftoverToEdit", {
			defaultValue:
				"A server process from the previous session is still running. Resolve it in the recovery prompt before editing.",
		})
	}

	return (
		<section
			className="flex min-w-0 flex-col gap-4"
			aria-label={t("servers.tabs.settings", { defaultValue: "Settings" })}
		>
			{!editable && (
				<p
					role="status"
					className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
				>
					<LockKeyhole aria-hidden="true" className="size-4 shrink-0" />
					{editHint}
				</p>
			)}
			<div
				className={cn(
					"grid min-w-0 gap-4",
					server.core !== "bedrock" && "@4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
				)}
			>
				<ServerIdentitySettings key={`identity-${server.id}`} server={server} editable={editable} />
				{server.core !== "bedrock" && (
					<ServerIconSettings key={`icon-${server.id}`} serverId={server.id} editable={editable} />
				)}
			</div>
			<ServerPropertiesSettings
				key={`properties-${server.id}`}
				server={server}
				editable={editable}
			/>
			<ServerVersionSettings server={server} status={status} />
			<div className="rounded-2xl border border-border bg-card/65 p-3">
				<button
					type="button"
					aria-expanded={showFiles}
					className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-2 text-left text-sm font-medium hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
					onClick={() => {
						setShowFiles(!showFiles)
						setFilesOpened(true)
					}}
				>
					{t("servers.settings.advancedFiles", { defaultValue: "Advanced configuration files" })}
					<ChevronDown
						aria-hidden="true"
						className={
							showFiles
								? "size-4 rotate-180 motion-safe:transition-transform"
								: "size-4 motion-safe:transition-transform"
						}
					/>
				</button>
				<AnimatedCollapse show={showFiles} keepMounted={filesOpened} innerClassName="pt-3">
					<ServerConfigFilesSettings
						key={`files-${server.id}`}
						serverId={server.id}
						editable={editable}
					/>
				</AnimatedCollapse>
			</div>
		</section>
	)
}

export default ServerSettingsPanel
