import { useQuery } from "@tanstack/react-query"
import { type FormEvent, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { serverLogsQueryOptions, useSendServerCommand } from "@/features/servers/api/serversApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"

interface ServerConsoleProps {
	serverId: string
	running: boolean
}

const VISIBLE_LOG_LINES = 1000
const LOG_REFRESH_INTERVAL_MS = 2000
const FOLLOW_TAIL_THRESHOLD_PX = 24

const ServerConsoleSession = ({ serverId, running }: ServerConsoleProps) => {
	const { t } = useTranslation()
	const logs = useQuery({
		...serverLogsQueryOptions(serverId),
		refetchInterval: running ? LOG_REFRESH_INTERVAL_MS : false,
	})
	const sendCommand = useSendServerCommand()

	const viewportRef = useRef<HTMLDivElement>(null)
	const submissionInFlightRef = useRef(false)

	const [command, setCommand] = useState("")
	const [followTail, setFollowTail] = useState(true)

	const output = useMemo(() => {
		return logs.data?.slice(-VISIBLE_LOG_LINES).join("\n") ?? ""
	}, [logs.data])

	useLayoutEffect(() => {
		const viewport = viewportRef.current
		if (viewport && followTail) {
			viewport.scrollTop = viewport.scrollHeight
		}
	}, [output, followTail])

	const commandToSend = command.trim()
	const canSubmit = running && !sendCommand.isPending && commandToSend.length > 0
	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (!canSubmit || submissionInFlightRef.current) {
			return
		}

		submissionInFlightRef.current = true
		sendCommand.mutate(
			{ serverId, command: commandToSend },
			{
				onSuccess: () => {
					setCommand("")
					void logs.refetch()
				},
				onSettled: () => {
					submissionInFlightRef.current = false
				},
			},
		)
	}

	return (
		<section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-xl border border-border bg-card p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-sm font-medium">
					{!running && output
						? t("servers.console.previousOutput", { defaultValue: "Previous session output" })
						: t("servers.console.sessionOutput", { defaultValue: "Session output" })}
				</h2>
				<div className="flex min-w-0 flex-wrap gap-2">
					{!followTail && output && (
						<Button
							variant="outline"
							className="min-h-11 pointer-fine:min-h-0"
							onClick={() => {
								setFollowTail(true)
							}}
						>
							{t("servers.console.jumpToLatest", { defaultValue: "Jump to latest" })}
						</Button>
					)}
					<Button
						variant="outline"
						className="min-h-11 pointer-fine:min-h-0"
						disabled={logs.isFetching}
						onClick={() => {
							void logs.refetch()
						}}
					>
						{logs.isError ? t("common.retry") : t("common.refresh")}
					</Button>
				</div>
			</div>

			{logs.isError && (
				<p role="alert" className="text-sm text-destructive">
					{getApiErrorMessage(
						logs.error,
						t("servers.console.loadFailed", { defaultValue: "Could not load server output." }),
					)}
				</p>
			)}
			<div
				ref={viewportRef}
				role="region"
				aria-label={t("servers.console.sessionOutput", { defaultValue: "Session output" })}
				tabIndex={0}
				onScroll={(event) => {
					const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
					setFollowTail(scrollHeight - scrollTop - clientHeight <= FOLLOW_TAIL_THRESHOLD_PX)
				}}
				className="custom-scrollbar h-[clamp(9rem,calc(100dvh-33rem),36rem)] min-w-0 overflow-auto overscroll-contain rounded-lg border border-border bg-background p-3 focus-visible:ring-2 focus-visible:ring-ring @xl:h-[clamp(12rem,calc(100dvh-18rem),48rem)]"
			>
				{logs.isPending && (
					<p role="status" className="text-sm text-muted-foreground">
						{t("common.loading")}
					</p>
				)}
				{logs.isSuccess && !output && (
					<p className="text-sm text-muted-foreground">
						{t("servers.console.noOutput", { defaultValue: "No session output available." })}
					</p>
				)}
				{output && (
					<pre className="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{output}</pre>
				)}
			</div>

			<form
				className="grid min-w-0 gap-2 @sm:grid-cols-[minmax(0,1fr)_auto]"
				onSubmit={handleSubmit}
			>
				<Input
					aria-label={t("servers.console.command", { defaultValue: "Server command" })}
					className="min-h-11 min-w-0 font-mono pointer-fine:min-h-0"
					disabled={!running}
					readOnly={sendCommand.isPending}
					autoComplete="off"
					value={command}
					onChange={(event) => {
						setCommand(event.currentTarget.value)
					}}
				/>
				<Button type="submit" disabled={!canSubmit} className="min-h-11 pointer-fine:min-h-0">
					{t("servers.console.sendCommand", { defaultValue: "Send command" })}
				</Button>
			</form>
			{!running && (
				<p className="text-sm text-muted-foreground">
					{t("servers.console.commandsUnavailable", {
						defaultValue: "Start the server to send commands.",
					})}
				</p>
			)}
			{sendCommand.isError && (
				<p role="alert" className="text-sm text-destructive">
					{getApiErrorMessage(
						sendCommand.error,
						t("servers.console.commandFailed", { defaultValue: "Could not send the command." }),
					)}
				</p>
			)}
		</section>
	)
}

const ServerConsole = ({ serverId, running }: ServerConsoleProps) => {
	return <ServerConsoleSession key={serverId} serverId={serverId} running={running} />
}

export default ServerConsole
