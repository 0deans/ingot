import { ChevronDown, FolderOpen } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { BedrockPackInfo } from "@/bindings"
import {
	useBedrockPacks,
	useDeleteBedrockPack,
	useOpenBedrockServerSubfolder,
	useSetBedrockPackEnabled,
} from "@/features/servers/api/serverPlayersAndMapApi"
import AddonRequestState from "@/features/servers/components/addons/AddonRequestState"
import AddonRow from "@/features/servers/components/addons/AddonRow"
import RemoveAddonDialog from "@/features/servers/components/addons/RemoveAddonDialog"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { formatNumber } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import {
	DropdownMenu,
	DropdownMenuTrigger,
	DropdownMenuContent,
	DropdownMenuItem,
} from "@/shared/ui/dropdown-menu"

interface InstalledBedrockPacksProps {
	serverId: string
	canChange: boolean
	onBrowse: () => void
}

const InstalledBedrockPacks = ({ serverId, canChange, onBrowse }: InstalledBedrockPacksProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const isAndroid = isAndroidApp()
	const installed = useBedrockPacks(serverId)
	const remove = useDeleteBedrockPack()
	const toggle = useSetBedrockPackEnabled()
	const openFolder = useOpenBedrockServerSubfolder()

	const [removing, setRemoving] = useState<BedrockPackInfo | null>(null)

	const userPacks = (installed.data ?? []).filter((pack) => {
		return !pack.system
	})
	const pending = remove.isPending || toggle.isPending
	const canManage = canChange && !pending
	const actionError = toggle.error ?? openFolder.error
	const behaviorLabel = t("servers.addons.behaviorPacks")
	const resourceLabel = t("servers.addons.resourcePacks")
	const locations = [
		{ folder: "behavior_packs", label: t("servers.addons.openBehaviorPacksFolder") },
		{ folder: "resource_packs", label: t("servers.addons.openResourcePacksFolder") },
	]

	const togglePack = (pack: BedrockPackInfo) => {
		if (!canManage) {
			return
		}
		toggle.mutate({ serverId, packId: pack.id, packType: pack.packType, enabled: !pack.enabled })
	}

	const removePack = () => {
		if (!removing || !canManage) {
			return
		}
		remove.mutate(
			{ serverId, folderName: removing.folderName, packType: removing.packType },
			{
				onSuccess: () => {
					setRemoving(null)
				},
			},
		)
	}

	return (
		<div className="flex min-w-0 flex-col gap-3">
			<div className="flex min-w-0 items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<h3 className="truncate text-sm font-semibold" title={t("servers.addons.installed")}>
						{t("servers.addons.installed")}
					</h3>
					{installed.isSuccess && (
						<span className="shrink-0 rounded-full bg-foreground/8 px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
							{formatNumber(userPacks.length, locale)}
						</span>
					)}
				</div>
				{!isAndroid && (
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									type="button"
									variant="outline"
									disabled={openFolder.isPending}
									className="rounded-xl text-xs"
									aria-label={t("instanceDetail.content.openFolder")}
									title={t("instanceDetail.content.openFolder")}
								/>
							}
						>
							<FolderOpen aria-hidden="true" />
							<span className="hidden @lg:inline">{t("instanceDetail.content.openFolder")}</span>
							<ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-max max-w-[calc(100vw-2rem)]">
							{locations.map(({ folder, label }) => {
								return (
									<DropdownMenuItem
										key={folder}
										disabled={openFolder.isPending}
										onClick={() => {
											openFolder.mutate({ serverId, subfolder: folder })
										}}
									>
										{label}
									</DropdownMenuItem>
								)
							})}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			{actionError && (
				<p role="alert" className="text-sm wrap-anywhere text-destructive">
					{getApiErrorMessage(actionError, t("servers.addons.actionFailed"))}
				</p>
			)}
			<AddonRequestState
				pending={installed.isPending}
				error={installed.error}
				empty={installed.isSuccess && userPacks.length === 0}
				emptyMessage={t("servers.addons.noneInstalled")}
				emptyAction={
					<Button type="button" variant="outline" onClick={onBrowse}>
						{t("servers.addons.browseCatalog")}
					</Button>
				}
				retry={() => {
					void installed.refetch()
				}}
			/>
			{userPacks.length > 0 && (
				<ul className="flex flex-col gap-2">
					{userPacks.map((pack) => {
						const kind = pack.packType === "behavior" ? behaviorLabel : resourceLabel
						const state = pack.enabled
							? t("servers.addons.activeInWorld")
							: t("servers.addons.inactiveInWorld")
						const metadataParts = [kind, pack.version, state].filter((part): part is string => {
							return Boolean(part)
						})
						const metadata =
							metadataParts.length === 0
								? ""
								: metadataParts.reduce((acc, part) => {
										return t("common.metaPair", { first: acc, second: part })
									})
						return (
							<AddonRow
								key={`${pack.packType}:${pack.folderName}`}
								name={pack.name}
								metadata={metadata}
								description={pack.description}
								actions={
									<>
										<Button
											type="button"
											variant="outline"
											disabled={!canManage}
											onClick={() => {
												togglePack(pack)
											}}
											className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal"
										>
											{pack.enabled ? t("common.disable") : t("common.enable")}
										</Button>
										<Button
											type="button"
											variant="ghost"
											disabled={!canManage}
											onClick={() => {
												remove.reset()
												setRemoving(pack)
											}}
											className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal"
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

			{removing && (
				<RemoveAddonDialog
					name={removing.name}
					pending={remove.isPending}
					canChange={canChange}
					error={remove.error}
					close={() => {
						setRemoving(null)
					}}
					confirm={removePack}
				/>
			)}
		</div>
	)
}

export default InstalledBedrockPacks
