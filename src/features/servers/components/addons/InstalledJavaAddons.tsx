import { useQueryClient } from "@tanstack/react-query"
import { RefreshCw } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { InstalledPlugin, PluginUpdate } from "@/bindings"
import {
	useCheckServerPluginUpdates,
	useInstallServerPlugin,
	useRemoveServerPlugin,
	useSetServerPluginEnabled,
} from "@/features/servers/api/serverPluginsApi"
import {
	serverKeys,
	useInstallServerCompanion,
	useServerCompanionStatus,
	useServerPlugins,
} from "@/features/servers/api/serversApi"
import AddonRequestState from "@/features/servers/components/addons/AddonRequestState"
import AddonRow from "@/features/servers/components/addons/AddonRow"
import RemoveAddonDialog from "@/features/servers/components/addons/RemoveAddonDialog"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatContentSource } from "@/shared/i18n/domainLabels"
import { formatBytes, formatList, formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface InstalledJavaAddonsProps {
	serverId: string
	canChange: boolean
	onBrowse: () => void
}

interface RemovalTarget {
	name: string
	fileName: string
}

const InstalledJavaAddons = ({ serverId, canChange, onBrowse }: InstalledJavaAddonsProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const client = useQueryClient()
	const installed = useServerPlugins(serverId)
	const companionQuery = useServerCompanionStatus(serverId)
	const updates = useCheckServerPluginUpdates()
	const install = useInstallServerPlugin()
	const installCompanion = useInstallServerCompanion()
	const toggle = useSetServerPluginEnabled()
	const remove = useRemoveServerPlugin()

	const [removing, setRemoving] = useState<RemovalTarget | null>(null)
	const [appliedUpdates, setAppliedUpdates] = useState<ReadonlySet<string>>(new Set())

	const plugins = (installed.data ?? []).filter((plugin) => {
		return !plugin.system
	})
	const companion = companionQuery.data
	const hasTrackedAddons = plugins.some((plugin) => {
		return Boolean(plugin.source)
	})
	const updateLabel = updates.isPending ? t("common.loading") : t("servers.addons.checkUpdates")
	const pending =
		install.isPending || toggle.isPending || remove.isPending || installCompanion.isPending
	const canManage = canChange && !pending
	const actionError = updates.error ?? install.error ?? toggle.error ?? installCompanion.error

	const refreshCompanion = () => {
		void client.invalidateQueries({ queryKey: serverKeys.companion(serverId) })
	}

	const checkUpdates = () => {
		setAppliedUpdates(new Set())
		updates.mutate(serverId)
	}

	const updatePlugin = (plugin: InstalledPlugin, update: PluginUpdate) => {
		if (!canManage || !update.latest.downloadUrl || !plugin.source || !plugin.projectId) {
			return
		}

		install.mutate(
			{
				serverId,
				source: plugin.source,
				projectId: plugin.projectId,
				versionId: update.latest.id,
			},
			{
				onSuccess: (report) => {
					setAppliedUpdates((previous) => {
						return new Set([...previous, update.fileName])
					})
					if (report.warnings.length > 0) {
						toast.warning(report.warnings.join("\n"))
					}
				},
			},
		)
	}

	const togglePlugin = (fileName: string, enabled: boolean) => {
		if (!canManage) {
			return
		}
		toggle.mutate({ serverId, fileName, enabled }, { onSuccess: refreshCompanion })
	}

	const removePlugin = () => {
		if (!removing || !canManage) {
			return
		}
		remove.mutate(
			{ serverId, fileName: removing.fileName },
			{
				onSuccess: () => {
					refreshCompanion()
					setRemoving(null)
				},
			},
		)
	}

	return (
		<div className="flex min-w-0 flex-col gap-3">
			<div className="flex min-w-0 items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<h3
						title={t("servers.addons.installedAddons")}
						className="truncate text-sm font-semibold"
					>
						{t("servers.addons.installedAddons")}
					</h3>
					{installed.isSuccess && (
						<span className="shrink-0 rounded-full bg-foreground/8 px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
							{formatNumber(plugins.length, locale)}
						</span>
					)}
				</div>
				{hasTrackedAddons && (
					<Button
						type="button"
						variant="outline"
						disabled={updates.isPending}
						onClick={checkUpdates}
						aria-label={updateLabel}
						title={updateLabel}
						aria-busy={updates.isPending}
						className="shrink-0 rounded-xl text-xs @max-lg:size-9 @max-lg:p-0 [&[aria-busy=true]>svg]:motion-safe:animate-spin"
					>
						<RefreshCw aria-hidden="true" className="size-4" />
						<span className="hidden @lg:inline">{updateLabel}</span>
					</Button>
				)}
			</div>

			{actionError && (
				<p role="alert" className="text-sm wrap-anywhere text-destructive">
					{getApiErrorMessage(actionError, t("servers.addons.actionFailed"))}
				</p>
			)}
			{updates.isSuccess && updates.data.length === 0 && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.addons.noUpdates")}
				</p>
			)}

			<AddonRequestState
				pending={installed.isPending}
				error={installed.error}
				empty={installed.isSuccess && plugins.length === 0}
				emptyMessage={
					companion?.fileName
						? t("servers.addons.noAdditionalAddons")
						: t("servers.addons.noneInstalled")
				}
				emptyAction={
					<Button type="button" variant="outline" onClick={onBrowse}>
						{t("servers.addons.browseCatalog")}
					</Button>
				}
				retry={() => {
					void installed.refetch()
				}}
			/>
			{plugins.length > 0 && (
				<ul className="flex flex-col gap-2">
					{plugins.map((plugin) => {
						const trackedVersion = plugin.version ?? t("servers.addons.unknownVersion")
						const metadataParts = [
							plugin.enabled ? t("servers.addons.enabled") : t("servers.addons.disabled"),
							trackedVersion,
							formatBytes(plugin.size, locale, t),
							plugin.source ? formatContentSource(plugin.source, t) : undefined,
							plugin.projectId ? undefined : plugin.fileName,
						].filter((part): part is string => {
							return Boolean(part)
						})
						const metadata = formatList(metadataParts, locale)
						const update = updates.data?.find((candidate) => {
							return (
								candidate.fileName === plugin.fileName && !appliedUpdates.has(candidate.fileName)
							)
						})
						return (
							<AddonRow
								key={plugin.fileName}
								name={plugin.name}
								metadata={metadata}
								description={plugin.description}
								iconUrl={plugin.iconUrl}
								actions={
									<>
										{update && (
											<Button
												type="button"
												disabled={!canManage || !update.latest.downloadUrl}
												onClick={() => {
													updatePlugin(plugin, update)
												}}
											>
												{t("servers.addons.updateTo", {
													version: update.latest.versionNumber,
												})}
											</Button>
										)}
										<Button
											type="button"
											variant="outline"
											disabled={!canManage}
											onClick={() => {
												togglePlugin(plugin.fileName, !plugin.enabled)
											}}
										>
											{plugin.enabled ? t("common.disable") : t("common.enable")}
										</Button>
										<Button
											type="button"
											variant="ghost"
											disabled={!canManage}
											onClick={() => {
												remove.reset()
												setRemoving({ name: plugin.name, fileName: plugin.fileName })
											}}
										>
											{t("servers.addons.remove")}
										</Button>
									</>
								}
							/>
						)
					})}
				</ul>
			)}

			{companionQuery.isError && (
				<AddonRequestState
					pending={false}
					error={companionQuery.error}
					retry={() => {
						void companionQuery.refetch()
					}}
				/>
			)}
			{companion?.supported && (
				<section className="grid min-w-0 gap-2 border-t border-border pt-3">
					<h3 className="text-sm font-semibold">{t("servers.addons.ingotIntegration")}</h3>
					<ul>
						<AddonRow
							name={t("servers.addons.companion")}
							metadata={companion.installedVersion ?? t("servers.addons.notInstalled")}
							actions={
								<>
									{(!companion.fileName ||
										companion.installedVersion !== companion.bundledVersion) && (
										<Button
											type="button"
											disabled={!canManage}
											onClick={() => {
												if (canManage) {
													installCompanion.mutate(serverId, {
														onSuccess: () => {
															void installed.refetch()
														},
													})
												}
											}}
										>
											{companion.fileName ? t("servers.addons.update") : t("common.install")}
										</Button>
									)}
									{companion.fileName && (
										<Button
											type="button"
											variant="outline"
											disabled={!canManage}
											onClick={() => {
												if (companion.fileName) {
													togglePlugin(companion.fileName, !companion.enabled)
												}
											}}
										>
											{companion.enabled ? t("common.disable") : t("common.enable")}
										</Button>
									)}
									{companion.fileName && (
										<Button
											type="button"
											variant="ghost"
											disabled={!canManage}
											onClick={() => {
												if (companion.fileName) {
													remove.reset()
													setRemoving({
														name: t("servers.addons.companion"),
														fileName: companion.fileName,
													})
												}
											}}
										>
											{t("servers.addons.remove")}
										</Button>
									)}
								</>
							}
						/>
					</ul>
				</section>
			)}

			{removing && (
				<RemoveAddonDialog
					name={removing.name}
					pending={remove.isPending}
					canChange={canChange}
					error={remove.error}
					close={() => {
						setRemoving(null)
					}}
					confirm={removePlugin}
				/>
			)}
		</div>
	)
}

export default InstalledJavaAddons
