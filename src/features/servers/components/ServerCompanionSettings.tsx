import { useTranslation } from "react-i18next"
import {
	useInstallServerCompanion,
	useServerCompanionStatus,
} from "@/features/servers/api/serversApi"
import SettingsSection from "@/features/servers/components/settings/SettingsSection"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"

interface ServerCompanionSettingsProps {
	serverId: string
	status: ServerRuntimeStatus
}

const ServerCompanionSettings = ({ serverId, status }: ServerCompanionSettingsProps) => {
	const { t } = useTranslation()
	const companion = useServerCompanionStatus(serverId)
	const install = useInstallServerCompanion()

	if (companion.isSuccess && !companion.data.supported) {
		return null
	}

	const installed = companion.data?.installedVersion
	const updateAvailable = !!installed && installed !== companion.data?.bundledVersion
	const canInstall = companion.data?.supported && (!installed || updateAvailable)
	const error = companion.error ?? install.error

	return (
		<SettingsSection title={t("servers.companion.title", { defaultValue: "Ingot Companion" })}>
			{companion.isPending && <p role="status">{t("common.loading")}</p>}
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{getApiErrorMessage(
						error,
						t("servers.companion.failed", {
							defaultValue: "Could not load or install the companion.",
						}),
					)}
				</p>
			)}
			{companion.isError && (
				<Button
					variant="outline"
					className="self-start"
					onClick={() => {
						void companion.refetch()
					}}
				>
					{t("common.retry")}
				</Button>
			)}
			{installed && (
				<p className="text-sm">
					{installed} · {companion.data?.enabled ? t("common.enabled") : t("common.disabled")}
				</p>
			)}
			{canInstall && (
				<Button
					className="self-start"
					disabled={status !== "stopped" || install.isPending}
					onClick={() => {
						install.mutate(serverId)
					}}
				>
					{updateAvailable
						? t("servers.companion.update", { defaultValue: "Update companion" })
						: t("common.install")}
				</Button>
			)}
			{canInstall && status !== "stopped" && (
				<p className="text-xs text-muted-foreground">
					{t("servers.companion.stopFirst", {
						defaultValue: "Stop the server to install or update the companion.",
					})}
				</p>
			)}
		</SettingsSection>
	)
}

export default ServerCompanionSettings
