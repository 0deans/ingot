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
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"

interface InstalledBedrockPacksProps {
	serverId: string
	canChange: boolean
	onBrowse: () => void
}

const InstalledBedrockPacks = ({ serverId, canChange, onBrowse }: InstalledBedrockPacksProps) => {
	const { t } = useTranslation()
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
	const behaviorLabel = t("servers.addons.behaviorPacks", { defaultValue: "Behavior packs" })
	const resourceLabel = t("servers.addons.resourcePacks", { defaultValue: "Resource packs" })
	const locations = [
		{ folder: "behavior_packs", label: behaviorLabel },
		{ folder: "resource_packs", label: resourceLabel },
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
			<div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-semibold">
					{t("servers.addons.installed", { defaultValue: "Installed" })}
				</h3>
				{!isAndroid && (
					<div className="flex flex-wrap gap-2">
						{locations.map(({ folder, label }) => {
							return (
								<Button
									key={folder}
									type="button"
									variant="outline"
									disabled={openFolder.isPending}
									onClick={() => {
										openFolder.mutate({ serverId, subfolder: folder })
									}}
									className="min-h-11 pointer-fine:min-h-0"
								>
									{t("servers.addons.openPackFolder", {
										defaultValue: "Open {{label}} folder",
										label,
									})}
								</Button>
							)
						})}
					</div>
				)}
			</div>

			{actionError && (
				<p role="alert" className="text-sm wrap-anywhere text-destructive">
					{getApiErrorMessage(
						actionError,
						t("servers.addons.actionFailed", { defaultValue: "The add-on action failed." }),
					)}
				</p>
			)}
			<AddonRequestState
				pending={installed.isPending}
				error={installed.error}
				empty={installed.isSuccess && userPacks.length === 0}
				emptyMessage={t("servers.addons.noneInstalled", {
					defaultValue: "No add-ons are installed.",
				})}
				emptyAction={
					<Button type="button" variant="outline" onClick={onBrowse}>
						{t("servers.addons.browseCatalog", { defaultValue: "Browse catalog" })}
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
							? t("servers.addons.activeInWorld", { defaultValue: "Active in world" })
							: t("servers.addons.inactiveInWorld", { defaultValue: "Inactive in world" })
						const metadata = [kind, pack.version, state].filter(Boolean).join(" · ")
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
											className="min-h-11 pointer-fine:min-h-0"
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
											className="min-h-11 pointer-fine:min-h-0"
										>
											{t("servers.addons.remove", { defaultValue: "Remove" })}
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
