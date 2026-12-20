import { useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { LeftoverServer } from "@/bindings"
import { useLeftoverServers, useStopLeftoverServer } from "@/features/shell/api/appApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { isTauriRuntime } from "@/shared/lib/tauriCommands"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"

const getProcessKey = ({ serverId, pid, startedAt }: LeftoverServer): string => {
	return `${serverId}:${pid}:${startedAt}`
}

const ServerRecoveryDialog = () => {
	const { i18n, t } = useTranslation()
	const leftovers = useLeftoverServers()
	const stopServer = useStopLeftoverServer()

	const stopInFlight = useRef(false)

	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
	const [confirmationKey, setConfirmationKey] = useState<string | null>(null)
	const [isStopping, setIsStopping] = useState(false)
	const [hasStoppedServer, setHasStoppedServer] = useState(false)
	const [stopError, setStopError] = useState<string | null>(null)

	const visibleServers = (leftovers.data ?? []).filter((server) => {
		return !dismissed.has(getProcessKey(server))
	})
	const target = visibleServers.find((server) => {
		return getProcessKey(server) === confirmationKey
	})
	const isOpen = visibleServers.length > 0 || isStopping || hasStoppedServer || stopError !== null
	const locale = i18n.resolvedLanguage
	const dateFormatter = useMemo(() => {
		return new Intl.DateTimeFormat(locale, {
			dateStyle: "medium",
			timeStyle: "short",
		})
	}, [locale])

	const dismiss = () => {
		if (stopInFlight.current) {
			return
		}

		const visibleKeys = visibleServers.map(getProcessKey)
		setDismissed((previous) => {
			return new Set([...previous, ...visibleKeys])
		})
		setConfirmationKey(null)
		setHasStoppedServer(false)
		setStopError(null)
	}

	const stopConfirmedServer = async (server: LeftoverServer) => {
		if (stopInFlight.current) {
			return
		}

		const processKey = getProcessKey(server)
		stopInFlight.current = true
		setIsStopping(true)
		setStopError(null)

		try {
			// The stop procedure accepts a server ID, so check its process identity again before calling it.
			const latest = await leftovers.refetch({ throwOnError: true })
			const matchesConfirmedProcess = latest.data?.some((candidate) => {
				return getProcessKey(candidate) === processKey
			})
			if (!matchesConfirmedProcess) {
				setConfirmationKey(null)
				setStopError(
					t("servers.recovery.processChanged", {
						defaultValue:
							"That process is no longer running. Review the updated list before stopping another process.",
					}),
				)
				return
			}

			await stopServer.mutateAsync(server.serverId)
			setDismissed((previous) => {
				return new Set([...previous, processKey])
			})
			setConfirmationKey(null)
			setHasStoppedServer(true)
		} catch (error: unknown) {
			setStopError(
				getApiErrorMessage(
					error,
					t("servers.recovery.stopFailed", { defaultValue: "Could not stop the server." }),
				),
			)
		} finally {
			stopInFlight.current = false
			setIsStopping(false)
		}
	}

	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) {
					dismiss()
				}
			}}
		>
			<DialogContent
				showCloseButton={false}
				className="max-h-[calc(100dvh-var(--ingot-titlebar-height,0px)-2rem)] overscroll-contain sm:max-w-lg"
			>
				<DialogHeader>
					<DialogTitle>
						{t("servers.recovery.title", { defaultValue: "Servers from the previous session" })}
					</DialogTitle>
					<DialogDescription>
						{t("servers.recovery.description", {
							defaultValue:
								"These servers are running without a console connection. You can leave them running or stop them individually.",
						})}
					</DialogDescription>
				</DialogHeader>

				{visibleServers.length > 0 ? (
					<ul className="flex flex-col gap-2">
						{visibleServers.map((server) => {
							const processKey = getProcessKey(server)
							const startedAt = new Date(server.startedAt * 1000)
							const hasStartTime = Number.isFinite(startedAt.getTime())

							return (
								<li
									key={processKey}
									className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-2.5"
								>
									<div className="min-w-0">
										<p className="font-medium wrap-break-word">{server.name}</p>
										{hasStartTime ? (
											<p className="text-xs text-muted-foreground">
												{t("servers.recovery.runningSince", {
													defaultValue: "Running since {{time}}",
													time: dateFormatter.format(startedAt),
												})}
											</p>
										) : null}
									</div>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={isStopping}
										aria-label={t("servers.recovery.stopNamed", {
											defaultValue: "Stop {{name}}",
											name: server.name,
										})}
										onClick={() => {
											setConfirmationKey(processKey)
											setStopError(null)
										}}
									>
										{t("common.stop")}
									</Button>
								</li>
							)
						})}
					</ul>
				) : null}

				{target ? (
					<section className="flex flex-col gap-3 rounded-lg border border-destructive/30 p-3">
						<p aria-live="polite">
							{t("servers.recovery.confirmDescription", {
								defaultValue:
									"Stop {{name}} now? Ingot must terminate its processes. Unsaved world changes may be lost.",
								name: target.name,
							})}
						</p>
						<div className="flex flex-wrap justify-end gap-2">
							<Button
								type="button"
								variant="outline"
								disabled={isStopping}
								onClick={() => {
									setConfirmationKey(null)
									setStopError(null)
								}}
							>
								{t("common.cancel")}
							</Button>
							<Button
								type="button"
								variant="destructive"
								disabled={isStopping}
								aria-busy={isStopping}
								onClick={() => {
									void stopConfirmedServer(target)
								}}
							>
								{isStopping
									? t("servers.recovery.stopping", { defaultValue: "Stopping…" })
									: t("servers.recovery.confirmStop", { defaultValue: "Stop server" })}
							</Button>
						</div>
					</section>
				) : null}

				{stopError ? (
					<p role="alert" className="text-sm text-destructive">
						{stopError}
					</p>
				) : null}

				{visibleServers.length === 0 && hasStoppedServer ? (
					<p role="status" className="text-sm text-muted-foreground">
						{t("servers.recovery.stopped", { defaultValue: "The selected servers have stopped." })}
					</p>
				) : null}

				<DialogFooter>
					<Button type="button" variant="outline" disabled={isStopping} onClick={dismiss}>
						{visibleServers.length > 0
							? t("servers.recovery.leaveRunning", { defaultValue: "Leave running" })
							: t("servers.recovery.done", { defaultValue: "Done" })}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

const LeftoverServersDialog = () => {
	if (!isTauriRuntime()) {
		return null
	}

	return <ServerRecoveryDialog />
}

export default LeftoverServersDialog
