import { AlertTriangle, ShieldAlert } from "lucide-react"
import { type FormEvent, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type {
	RemoteMutationAction,
	RemotePlayerAdminVerb,
	RemoteServerLifecycleState,
} from "@/bindings"
import {
	REMOTE_PLAYER_ADMIN_VERBS,
	type RemotePlayerTargetValidationError,
	validateRemotePlayerTarget,
} from "@/features/servers/lib/remoteActionValidation"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface RemotePlayerAdminCardProps {
	supported: boolean
	mutationsSupported: boolean
	lifecycleState: RemoteServerLifecycleState
	actionPending: boolean
	onRunAction: (action: RemoteMutationAction) => void
}

const RemotePlayerAdminCard = ({
	supported,
	mutationsSupported,
	lifecycleState,
	actionPending,
	onRunAction,
}: RemotePlayerAdminCardProps) => {
	const { t } = useTranslation()

	const [verb, setVerb] = useState<RemotePlayerAdminVerb>("kick")
	const [target, setTarget] = useState("")
	const [validationError, setValidationError] = useState<RemotePlayerTargetValidationError | null>(
		null,
	)

	const verbLabels = useMemo<Record<RemotePlayerAdminVerb, string>>(() => {
		return {
			kick: t("servers.remote.playerAdmin.verbs.kick"),
			ban: t("servers.remote.playerAdmin.verbs.ban"),
			pardon: t("servers.remote.playerAdmin.verbs.pardon"),
			whitelistAdd: t("servers.remote.playerAdmin.verbs.whitelistAdd"),
			whitelistRemove: t("servers.remote.playerAdmin.verbs.whitelistRemove"),
			op: t("servers.remote.playerAdmin.verbs.op"),
			deop: t("servers.remote.playerAdmin.verbs.deop"),
		}
	}, [t])

	const isRunning = lifecycleState === "running"
	const canSubmit = mutationsSupported && supported && isRunning && !actionPending

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (!canSubmit) {
			return
		}
		const error = validateRemotePlayerTarget(target)
		if (error !== null) {
			setValidationError(error)
			return
		}
		setValidationError(null)
		onRunAction({
			kind: "playerAdmin",
			verb,
			target,
		})
	}

	return (
		<section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4">
			<div className="flex items-center gap-2">
				<ShieldAlert aria-hidden="true" className="size-4 text-muted-foreground" />
				<h2 className="text-sm font-semibold">{t("servers.remote.playerAdmin.title")}</h2>
			</div>

			{!mutationsSupported && (
				<p className="text-xs text-muted-foreground">
					{t("servers.remote.mutationsUnavailableNotice")}
				</p>
			)}

			{mutationsSupported && !supported && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.playerAdmin.unsupportedCore")}
				</p>
			)}

			{mutationsSupported && supported && (
				<>
					<p
						role="note"
						className="border-warning/30 bg-warning/10 text-warning flex items-start gap-2 rounded-xl border p-2.5 text-xs"
					>
						<AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
						<span>{t("servers.remote.playerAdmin.pluginWarning")}</span>
					</p>

					<form className="flex min-w-0 flex-wrap items-end gap-2" onSubmit={handleSubmit}>
						<div className="min-w-40 flex-1">
							<Input
								aria-label={t("servers.remote.playerAdmin.targetLabel")}
								placeholder={t("servers.remote.playerAdmin.targetPlaceholder")}
								className="min-h-11 min-w-0 font-mono pointer-fine:min-h-0"
								autoComplete="off"
								disabled={actionPending || !isRunning}
								value={target}
								onChange={(event) => {
									setTarget(event.currentTarget.value)
									if (validationError !== null) {
										setValidationError(null)
									}
								}}
							/>
						</div>
						<Select<RemotePlayerAdminVerb>
							value={verb}
							items={verbLabels}
							disabled={actionPending || !isRunning}
							onValueChange={(next) => {
								if (next) {
									setVerb(next)
								}
							}}
						>
							<SelectTrigger
								aria-label={t("servers.remote.playerAdmin.actionLabel")}
								className="min-h-11 pointer-fine:min-h-0"
							>
								<SelectValue>{verbLabels[verb]}</SelectValue>
							</SelectTrigger>
							<SelectContent align="end">
								{REMOTE_PLAYER_ADMIN_VERBS.map((entry) => {
									return (
										<SelectItem key={entry} value={entry} label={verbLabels[entry]}>
											{verbLabels[entry]}
										</SelectItem>
									)
								})}
							</SelectContent>
						</Select>
						<Button
							type="submit"
							variant="outline"
							disabled={!canSubmit}
							className="min-h-11 pointer-fine:min-h-0"
						>
							{t("servers.remote.playerAdmin.submit")}
						</Button>
					</form>

					{!isRunning && (
						<p className="text-xs text-muted-foreground">
							{t("servers.remote.playerAdmin.requiresRunning")}
						</p>
					)}

					{validationError !== null && (
						<p role="alert" className="text-xs text-destructive">
							{t(`servers.remote.playerAdmin.validation.${validationError}`)}
						</p>
					)}
				</>
			)}
		</section>
	)
}

export default RemotePlayerAdminCard
