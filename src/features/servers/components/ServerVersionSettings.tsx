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
import { isAndroidApp } from "@/shared/lib/platform"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import SearchableSelect from "@/shared/ui/searchable-select"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface ServerVersionSettingsProps {
	server: ServerConfig
	status: ServerRuntimeStatus
}

type RecoveryAction = "recover" | "undo" | "discard"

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
	const [confirmation, setConfirmation] = useState<RecoveryAction | null>(null)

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
	const canChange = stopped && transaction.isSuccess && !incomplete && !transaction.data.error
	const selectedVersion = options.find((option) => {
		return option.value === version
	})
	const canCheck =
		canChange && !!selectedVersion && (core !== server.core || version !== server.gameVersion)
	const currentPlan =
		plan?.fromLoader === server.core && plan.fromGameVersion === server.gameVersion ? plan : null
	const canApply = canChange && !!currentPlan && (!currentPlan.downgrade || confirmDowngrade)
	const error =
		transaction.error ??
		preflight.error ??
		apply.error ??
		recover.error ??
		undo.error ??
		discard.error

	const resetPlan = () => {
		setPlan(null)
		setConfirmDowngrade(false)
		preflight.reset()
		apply.reset()
	}

	const runRecovery = () => {
		if (!stopped || !confirmation || !transaction.data) {
			return
		}
		const mutation = { recover, undo, discard }[confirmation]
		mutation.mutate(server.id, {
			onSuccess: () => {
				setConfirmation(null)
				resetPlan()
				void transaction.refetch()
			},
		})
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
			title={t("servers.versions.title", { defaultValue: "Core and version" })}
			description={t("servers.versions.description", {
				defaultValue: "Review changes to worlds and add-ons before switching a stopped server.",
			})}
		>
			{!pending && status !== "stopped" && (
				<p className="text-xs text-muted-foreground">
					{t("servers.versions.stopFirst", {
						defaultValue: "Stop the server to change its core or version.",
					})}
				</p>
			)}
			{transaction.data?.error && (
				<p role="alert" className="text-xs text-destructive">
					{transaction.data.error}
				</p>
			)}
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{getApiErrorMessage(
						error,
						t("servers.versions.failed", { defaultValue: "The version operation failed." }),
					)}
				</p>
			)}
			{(incomplete || transaction.data?.backup) && (
				<div className="flex flex-col gap-3 rounded-xl border border-border bg-background p-3">
					<p className="text-sm">
						{incomplete
							? t("instanceVersion.incompleteMigration")
							: t("servers.versions.backup", { defaultValue: "A version backup is available." })}
					</p>
					<div className="flex flex-wrap gap-2">
						{transaction.data?.canRecover && (
							<Button
								disabled={!stopped}
								onClick={() => {
									setConfirmation("recover")
								}}
							>
								{t("instanceVersion.recoverButton")}
							</Button>
						)}
						{!incomplete && transaction.data?.backup && (
							<>
								<Button
									variant="outline"
									disabled={!stopped}
									onClick={() => {
										setConfirmation("undo")
									}}
								>
									{t("instanceVersion.undoButton")}
								</Button>
								<Button
									variant="destructive"
									disabled={!stopped}
									onClick={() => {
										setConfirmation("discard")
									}}
								>
									{t("instanceVersion.discardButton")}
								</Button>
							</>
						)}
					</div>
				</div>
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
				className="self-start"
				disabled={!canCheck}
				onClick={() => {
					preflight.mutate(
						{ serverId: server.id, core, gameVersion: version },
						{ onSuccess: setPlan },
					)
				}}
			>
				{t("servers.versions.check", { defaultValue: "Review version change" })}
			</Button>

			{currentPlan && (
				<div className="flex flex-col gap-3 rounded-xl border border-border bg-background p-3">
					<p className="text-sm">
						{currentPlan.fromGameVersion} → {currentPlan.toGameVersion}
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
							{t("servers.versions.backupWorlds", {
								defaultValue: "Back up worlds before changing version",
							})}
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
							{t("servers.versions.acceptDowngrade", {
								defaultValue:
									"I understand that worlds opened in newer versions may become unusable after downgrading.",
							})}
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
										<p className="text-xs font-medium wrap-anywhere">{item.title}</p>
										{item.note && (
											<p className="text-xs wrap-anywhere text-muted-foreground">{item.note}</p>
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
											<SelectValue>{item.action}</SelectValue>
										</SelectTrigger>
										<SelectContent>
											{item.actions.map((action) => {
												return (
													<SelectItem key={action} value={action}>
														{action}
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

			<Dialog
				open={confirmation !== null}
				onOpenChange={(open) => {
					if (!open && !pending) {
						setConfirmation(null)
					}
				}}
			>
				<DialogContent showCloseButton={!pending}>
					<DialogHeader>
						<DialogTitle>
							{t("servers.versions.confirm", { defaultValue: "Confirm version recovery action" })}
						</DialogTitle>
						<DialogDescription>
							{t(`servers.versions.confirmation.${confirmation ?? "recover"}`, {
								defaultValue:
									"This action changes the server’s saved version or its recovery backup.",
							})}
						</DialogDescription>
					</DialogHeader>
					{error && (
						<p role="alert">
							{getApiErrorMessage(
								error,
								t("servers.versions.failed", { defaultValue: "The version operation failed." }),
							)}
						</p>
					)}
					<DialogFooter>
						<Button
							variant="outline"
							disabled={pending}
							onClick={() => {
								setConfirmation(null)
							}}
						>
							{t("common.cancel")}
						</Button>
						<Button
							variant={confirmation === "discard" ? "destructive" : "default"}
							disabled={!stopped}
							onClick={runRecovery}
						>
							{t("common.confirm")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</SettingsSection>
	)
}

export default ServerVersionSettings
