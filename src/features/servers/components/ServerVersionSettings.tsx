import { ClipboardCheck } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ItemAction, ServerConfig, ServerCoreType, VersionPlan } from "@/bindings"
import { useServerCoreVersions } from "@/features/play/api/versionsApi"
import LoaderIcon from "@/features/play/components/LoaderIcon"
import {
	useApplyServerVersionChange,
	useCheckServerVersionChange,
	useDiscardServerVersionBackup,
	useRecoverServerVersionChange,
	useServerVersionTransactionStatus,
	useUndoServerVersionChange,
} from "@/features/servers/api/serverVersionChangeApi"
import SettingsSection from "@/features/servers/components/settings/SettingsSection"
import {
	SERVER_CORE_LABELS,
	SERVER_CORES,
	type ServerRuntimeStatus,
} from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import VersionRecoveryCard, { type RecoveryAction } from "@/shared/components/VersionRecoveryCard"
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import SearchableSelect from "@/shared/ui/searchable-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface ServerVersionSettingsProps {
	server: ServerConfig
	status: ServerRuntimeStatus
}

const ServerVersionSettings = ({ server, status }: ServerVersionSettingsProps) => {
	const { t } = useTranslation()
	const isAndroid = isAndroidApp()
	const availableCores = isAndroid
		? SERVER_CORES.filter((choice) => {
				return choice !== "bedrock" || choice === server.core
			})
		: SERVER_CORES
	const transaction = useServerVersionTransactionStatus(server.id)
	const preflight = useCheckServerVersionChange()
	const apply = useApplyServerVersionChange()
	const recover = useRecoverServerVersionChange()
	const undo = useUndoServerVersionChange()
	const discard = useDiscardServerVersionBackup()

	const [core, setCore] = useState(server.core)
	const [version, setVersion] = useState("")
	const [plan, setPlan] = useState<VersionPlan | null>(null)
	const [confirmDowngrade, setConfirmDowngrade] = useState(false)
	const [backupWorlds, setBackupWorlds] = useState(true)

	const versions = useServerCoreVersions(core)
	const options = (versions.data ?? []).map((value) => {
		return { value, label: value }
	})
	const pending =
		preflight.isPending ||
		apply.isPending ||
		recover.isPending ||
		undo.isPending ||
		discard.isPending
	const stopped = status === "stopped" && !pending
	const incomplete = transaction.data?.isIncomplete === true
	const showRecovery = incomplete || !!transaction.data?.backup
	const canChange = stopped && transaction.isSuccess && !incomplete && !transaction.data.error
	const selectedVersion = options.find((option) => {
		return option.value === version
	})
	const canCheck =
		canChange && !!selectedVersion && (core !== server.core || version !== server.gameVersion)
	const currentPlan =
		plan?.fromLoader === server.core && plan.fromGameVersion === server.gameVersion ? plan : null
	const canApply = canChange && !!currentPlan && (!currentPlan.downgrade || confirmDowngrade)
	const error = transaction.error ?? preflight.error ?? apply.error

	const resetPlan = () => {
		setPlan(null)
		setConfirmDowngrade(false)
		preflight.reset()
		apply.reset()
	}

	const runRecovery = async (action: RecoveryAction) => {
		const mutation = { recover, undo, discard }[action]
		await mutation.mutateAsync(server.id)
		resetPlan()
		void transaction.refetch()
	}

	const setPlanAction = (index: number, action: ItemAction) => {
		setPlan((previous) => {
			if (!previous) {
				return previous
			}
			const items = previous.items.map((item, position) => {
				if (position !== index || !item.actions.includes(action)) {
					return item
				}
				return { ...item, action }
			})
			return { ...previous, items }
		})
	}

	return (
		<SettingsSection
			title={t("servers.versions.title")}
			description={t("servers.versions.description")}
		>
			{!pending && status !== "stopped" && (
				<p className="text-xs text-muted-foreground">{t("servers.versions.stopFirst")}</p>
			)}
			{!showRecovery && transaction.data?.error && (
				<p role="alert" className="text-xs wrap-anywhere text-destructive">
					{transaction.data.error}
				</p>
			)}
			{error && (
				<p role="alert" className="text-xs wrap-anywhere text-destructive">
					{getApiErrorMessage(error, t("servers.versions.failed"))}
				</p>
			)}
			{showRecovery && transaction.data && (
				<VersionRecoveryCard
					key={server.id}
					target="server"
					transaction={transaction.data}
					stopped={status === "stopped"}
					pending={pending}
					onAction={runRecovery}
				/>
			)}
			<div className="grid min-w-0 gap-2 @lg:grid-cols-2">
				<Select<ServerCoreType>
					value={core}
					disabled={!canChange}
					onValueChange={(value) => {
						if (value) {
							setCore(value)
							setVersion("")
							resetPlan()
						}
					}}
				>
					<SelectTrigger
						aria-label={t("servers.creatorModal.coreLabel")}
						className="w-full min-w-0"
					>
						<SelectValue>
							<LoaderIcon loader={core} size={16} alt="" />
							<span>{SERVER_CORE_LABELS[core]}</span>
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{availableCores.map((choice) => {
							return (
								<SelectItem key={choice} value={choice}>
									<span className="inline-flex items-center gap-2">
										<LoaderIcon loader={choice} size={16} alt="" />
										{SERVER_CORE_LABELS[choice]}
									</span>
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
				<div>
					<span id="server-migration-version" className="sr-only">
						{t("servers.creatorModal.versionLabel")}
					</span>
					<SearchableSelect
						ariaLabelledBy="server-migration-version"
						disabled={!canChange || !versions.isSuccess}
						value={version}
						placeholder={t("servers.creatorModal.versionLabel")}
						options={options}
						onValueChange={(value) => {
							setVersion(value)
							resetPlan()
						}}
					/>
				</div>
			</div>
			{versions.isError && (
				<Button
					variant="outline"
					className="self-start"
					onClick={() => {
						void versions.refetch()
					}}
				>
					{t("common.retry")}
				</Button>
			)}
			<Button
				className="h-auto min-h-8 w-full max-w-full self-start py-1.5 text-xs whitespace-normal @lg:w-auto"
				variant={canCheck ? "default" : "secondary"}
				disabled={!canCheck}
				onClick={() => {
					preflight.mutate(
						{ serverId: server.id, core, gameVersion: version },
						{ onSuccess: setPlan },
					)
				}}
			>
				<ClipboardCheck aria-hidden="true" className="size-3.5" />
				{t("servers.versions.check")}
			</Button>

			{currentPlan && (
				<div className="flex flex-col gap-3 rounded-xl border border-border bg-background p-3">
					<p className="text-sm">
						{t("servers.versions.transition", {
							from: currentPlan.fromGameVersion,
							to: currentPlan.toGameVersion,
						})}
					</p>
					{currentPlan.worlds.length > 0 && (
						<label className="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								checked={backupWorlds}
								disabled={pending}
								onChange={(event) => {
									setBackupWorlds(event.currentTarget.checked)
								}}
							/>
							{t("servers.versions.backupWorlds")}
						</label>
					)}
					{currentPlan.downgrade && (
						<label className="flex items-start gap-2 text-sm text-destructive">
							<input
								type="checkbox"
								checked={confirmDowngrade}
								disabled={pending}
								onChange={(event) => {
									setConfirmDowngrade(event.currentTarget.checked)
								}}
							/>
							{t("servers.versions.acceptDowngrade")}
						</label>
					)}
					<ul className="max-h-64 space-y-2 overflow-y-auto">
						{currentPlan.items.map((item, index) => {
							return (
								<li
									key={`${item.folder}:${item.fileName ?? item.projectId ?? item.title}:${index}`}
									className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2"
								>
									<div className="min-w-0 flex-1">
										<p title={item.title} className="truncate text-xs font-medium">
											{item.title}
										</p>
										{item.note && (
											<p className="text-xs wrap-break-word text-muted-foreground">{item.note}</p>
										)}
									</div>
									<Select<ItemAction>
										value={item.action}
										disabled={pending || item.actions.length <= 1}
										onValueChange={(value) => {
											if (value) {
												setPlanAction(index, value)
											}
										}}
									>
										<SelectTrigger aria-label={item.title}>
											<SelectValue>{t(`servers.versions.actions.${item.action}`)}</SelectValue>
										</SelectTrigger>
										<SelectContent>
											{item.actions.map((action) => {
												return (
													<SelectItem key={action} value={action}>
														{t(`servers.versions.actions.${action}`)}
													</SelectItem>
												)
											})}
										</SelectContent>
									</Select>
								</li>
							)
						})}
					</ul>
					<Button
						className="self-start"
						disabled={!canApply}
						onClick={() => {
							apply.mutate(
								{ plan: currentPlan, backupWorlds },
								{
									onSuccess: () => {
										resetPlan()
									},
									onSettled: () => {
										void transaction.refetch()
									},
								},
							)
						}}
					>
						{t("instanceVersion.applyChange")}
					</Button>
				</div>
			)}
		</SettingsSection>
	)
}

export default ServerVersionSettings
