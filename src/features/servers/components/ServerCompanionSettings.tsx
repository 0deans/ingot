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
	const statusText = installed
		? t("common.metaPair", {
				first: installed,
				second: companion.data?.enabled ? t("common.enabled") : t("common.disabled"),
			})
		: undefined
	const stopFirst =
		canInstall && status !== "stopped" ? t("servers.companion.stopFirst") : undefined

	let action = null
	if (companion.isError) {
		action = (
			<Button
				type="button"
				variant="outline"
				size="sm"
				onClick={() => {
					void companion.refetch()
				}}
			>
				{t("common.retry")}
			</Button>
		)
	} else if (canInstall) {
		action = (
			<Button
				type="button"
				size="sm"
				disabled={status !== "stopped" || install.isPending}
				onClick={() => {
					install.mutate(serverId)
				}}
			>
				{updateAvailable ? t("servers.companion.update") : t("common.install")}
			</Button>
		)
	} else if (statusText) {
		action = (
			<span className="rounded-full border border-border bg-background/60 px-2.5 py-1 text-xs font-medium text-muted-foreground">
				{statusText}
			</span>
		)
	}

	return (
		<SettingsSection
			title={t("servers.companion.title")}
			description={canInstall ? (statusText ?? stopFirst) : undefined}
			action={action}
		>
			{companion.isPending && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{error && (
				<p role="alert" className="text-xs wrap-anywhere text-destructive">
					{getApiErrorMessage(error, t("servers.companion.failed"))}
				</p>
			)}
			{statusText && stopFirst && <p className="text-xs text-muted-foreground">{stopFirst}</p>}
		</SettingsSection>
	)
}

export default ServerCompanionSettings
