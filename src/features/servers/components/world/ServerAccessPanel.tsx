import { Ban, ShieldCheck, UserCheck } from "lucide-react"
import { useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import type { AccessListKind, ServerConfig } from "@/bindings"
import {
	useAddAccessEntry,
	useRemoveAccessEntry,
	useServerAccessList,
} from "@/features/servers/api/serverConfigApi"
import { isJavaPlayerName } from "@/features/servers/components/world/PlayerModeration"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import { Input } from "@/shared/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

interface ServerAccessPanelProps {
	server: ServerConfig
	status: ServerRuntimeStatus
	search: string
}

interface AccessListProps {
	server: ServerConfig
	kind: AccessListKind
	editable: boolean
	search: string
}

type AccessChange =
	| { action: "add"; name: string }
	| { action: "remove"; name: string; rowKey: string }

const AccessList = ({ server, kind, editable, search }: AccessListProps) => {
	const { t } = useTranslation()
	const roster = useServerAccessList(server.id, kind)
	const addEntry = useAddAccessEntry()
	const removeEntry = useRemoveAccessEntry()

	const [draft, setDraft] = useState("")
	const [change, setChange] = useState<AccessChange | null>(null)
	const [error, setError] = useState<string | null>(null)

	const pending = addEntry.isPending || removeEntry.isPending
	const canEdit = editable && roster.isSuccess
	const entries = (roster.data ?? []).filter((entry) => {
		if (change?.action === "remove" && change.rowKey === (entry.uuid || entry.name)) {
			return true
		}
		return entry.name.toLowerCase().includes(search)
	})

	const confirmChange = async () => {
		if (!change || pending || !canEdit) {
			return
		}
		const input = { serverId: server.id, kind, name: change.name }
		setError(null)
		try {
			if (change.action === "add") {
				await addEntry.mutateAsync(input)
				setDraft("")
			} else {
				await removeEntry.mutateAsync(input)
			}
			setChange(null)
		} catch (cause: unknown) {
			setError(
				getApiErrorMessage(
					cause,
					t("servers.access.updateFailed", { defaultValue: "Could not update the access list." }),
				),
			)
			void roster.refetch()
		}
	}

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		const name = draft.trim()
		if (!canEdit || pending || change) {
			return
		}
		if (!isJavaPlayerName(name)) {
			setError(
				t("servers.access.invalidName", {
					defaultValue: "Enter a Minecraft username using letters, digits, or underscores.",
				}),
			)
			return
		}
		setError(null)
		setChange({ action: "add", name })
	}

	const confirmation = change && (
		<div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-2.5">
			<p className="grow text-sm wrap-anywhere">
				{change.action === "add"
					? t("servers.access.confirmAdd", {
							defaultValue: "Add {{name}} to this list?",
							name: change.name,
						})
					: t("servers.access.confirmRemove", {
							defaultValue: "Remove {{name}} from this list?",
							name: change.name,
						})}
			</p>
			<Button
				type="button"
				variant="outline"
				disabled={pending}
				onClick={() => {
					setChange(null)
					setError(null)
				}}
			>
				{t("common.cancel")}
			</Button>
			<Button
				type="button"
				variant={change.action === "remove" ? "destructive" : "default"}
				disabled={pending || !canEdit}
				onClick={() => {
					void confirmChange()
				}}
			>
				{t("common.confirm")}
			</Button>
		</div>
	)

	return (
		<div className="flex min-w-0 flex-col gap-3">
			{roster.isPending && (
				<p role="status" className="text-sm text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{roster.isError && (
				<div className="flex flex-wrap items-center gap-2">
					<p role="alert" className="text-sm wrap-anywhere text-destructive">
						{getApiErrorMessage(
							roster.error,
							t("servers.access.loadFailed", { defaultValue: "Could not load the access list." }),
						)}
					</p>
					<Button
						type="button"
						size="sm"
						variant="outline"
						onClick={() => {
							void roster.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}
			{canEdit && (
				<form className="flex min-w-0 flex-wrap gap-2" onSubmit={handleSubmit}>
					<Input
						className="w-auto min-w-32 flex-1"
						aria-label={t("servers.access.playerName", { defaultValue: "Player name" })}
						placeholder={t("servers.access.playerName", { defaultValue: "Player name" })}
						value={draft}
						disabled={pending || change !== null}
						onChange={(event) => {
							setDraft(event.currentTarget.value)
						}}
					/>
					<Button type="submit" disabled={pending || change !== null || draft.trim().length === 0}>
						{t("servers.access.addPlayer", { defaultValue: "Add player" })}
					</Button>
				</form>
			)}
			{change?.action === "add" && confirmation}
			{roster.isSuccess && roster.data.length === 0 && (
				<p className="text-sm text-muted-foreground">
					{t("servers.access.empty", { defaultValue: "This list is empty." })}
				</p>
			)}
			{roster.isSuccess && roster.data.length > 0 && entries.length === 0 && (
				<p className="text-sm text-muted-foreground">
					{t("servers.access.noMatchingPlayers", {
						defaultValue: "No matching players in this list.",
					})}
				</p>
			)}
			{entries.length > 0 && (
				<ul className="divide-y divide-border rounded-xl border border-border bg-background/45">
					{entries.map((entry) => {
						const rowKey = entry.uuid || entry.name
						const confirmingRemoval = change?.action === "remove" && change.rowKey === rowKey
						return (
							<li
								key={rowKey}
								className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3 text-sm"
							>
								<div className="min-w-0 flex-1 wrap-anywhere">
									<p>{entry.name}</p>
									{entry.level !== null && (
										<p className="text-xs text-muted-foreground">
											{t("servers.access.operatorLevel", {
												defaultValue: "Permission level {{level}}",
												level: entry.level,
											})}
										</p>
									)}
									{entry.reason && <p className="text-xs text-muted-foreground">{entry.reason}</p>}
								</div>
								{canEdit && !confirmingRemoval && isJavaPlayerName(entry.name) && (
									<Button
										type="button"
										size="sm"
										variant="outline"
										aria-label={t("servers.access.removeNamed", {
											defaultValue: "Remove {{name}} from the list",
											name: entry.name,
										})}
										disabled={pending || change !== null}
										onClick={() => {
											setError(null)
											setChange({ action: "remove", name: entry.name, rowKey })
										}}
									>
										{t("servers.access.remove", { defaultValue: "Remove" })}
									</Button>
								)}
								{confirmingRemoval && <div className="w-full">{confirmation}</div>}
							</li>
						)
					})}
				</ul>
			)}
			{error && (
				<p role="alert" className="text-sm wrap-anywhere text-destructive">
					{error}
				</p>
			)}
		</div>
	)
}

const accessIcons = { whitelist: UserCheck, ops: ShieldCheck, bans: Ban }

const ServerAccessPanel = ({ server, status, search }: ServerAccessPanelProps) => {
	const { t } = useTranslation()
	const [kind, setKind] = useState<AccessListKind>("whitelist")
	const bedrock = server.core === "bedrock"
	const editable =
		!bedrock && (status === "stopped" || status === "sleeping" || status === "running")
	const labels: Record<AccessListKind, string> = {
		whitelist: t("servers.access.whitelist", { defaultValue: "Allowlist" }),
		ops: t("servers.access.operators", { defaultValue: "Operators" }),
		bans: t("servers.access.bans", { defaultValue: "Bans" }),
	}
	const options: AccessListKind[] = ["whitelist", "ops"]
	if (!bedrock) {
		options.push("bans")
	}
	const SelectedIcon = accessIcons[kind]
	return (
		<section
			className="flex min-w-0 flex-col gap-3"
			aria-label={t("servers.players.access", { defaultValue: "Access" })}
		>
			<div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
				<h3 className="mr-auto text-sm font-semibold">
					{t("servers.access.lists", { defaultValue: "Access lists" })}
				</h3>
				<Select<AccessListKind>
					value={kind}
					items={labels}
					onValueChange={(next) => {
						if (next) {
							setKind(next)
						}
					}}
				>
					<SelectTrigger
						aria-label={t("servers.access.listType", { defaultValue: "Access list type" })}
					>
						<SelectValue>
							<SelectedIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
							{labels[kind]}
						</SelectValue>
					</SelectTrigger>
					<SelectContent align="end">
						{options.map((value) => {
							const Icon = accessIcons[value]
							return (
								<SelectItem key={value} value={value} label={labels[value]}>
									<span className="flex items-center gap-2">
										<Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
										{labels[value]}
									</span>
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
			</div>
			{!editable && (
				<p className="rounded-lg bg-muted/40 p-2.5 text-xs text-muted-foreground">
					{bedrock
						? t("servers.access.bedrockReadOnly", {
								defaultValue: "Bedrock access lists are read-only here.",
							})
						: t("servers.access.waitToEdit", {
								defaultValue:
									"Access lists can be edited once the server status is confirmed and it finishes changing state.",
							})}
				</p>
			)}
			<AccessList key={kind} server={server} kind={kind} editable={editable} search={search} />
		</section>
	)
}

export default ServerAccessPanel
