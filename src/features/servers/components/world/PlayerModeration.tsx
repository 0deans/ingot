import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { serverConfigKeys } from "@/features/servers/api/serverConfigApi"
import { serverWorldDataKeys } from "@/features/servers/api/serverPlayersAndMapApi"
import { useSendServerCommand } from "@/features/servers/api/serversApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"
import { toast } from "@/shared/ui/sonner"

interface PlayerModerationProps {
	serverId: string
	name: string
}

type ConfirmAction = "kick" | "ban"
const GAME_MODES = ["survival", "creative", "adventure", "spectator"] as const
type GameMode = (typeof GAME_MODES)[number]

export const isJavaPlayerName = (name: string): boolean => {
	return /^[A-Za-z0-9_]{1,16}$/.test(name)
}

const PlayerModeration = ({ serverId, name }: PlayerModerationProps) => {
	const { t } = useTranslation()
	const queryClient = useQueryClient()
	const send = useSendServerCommand()

	const [confirm, setConfirm] = useState<ConfirmAction | null>(null)

	const run = async (command: string) => {
		if (send.isPending || !isJavaPlayerName(name)) {
			return
		}
		try {
			await send.mutateAsync({ serverId, command })
			setConfirm(null)
			toast.success(
				t("servers.players.commandSent", { defaultValue: "Command sent to the server." }),
			)
			void queryClient.invalidateQueries({ queryKey: [...serverWorldDataKeys.all, serverId] })
			void queryClient.invalidateQueries({
				queryKey: serverConfigKeys.accessList(serverId, "bans"),
			})
		} catch (error: unknown) {
			toast.error(
				getApiErrorMessage(
					error,
					t("servers.players.commandFailed", {
						defaultValue: "Could not send the player command.",
					}),
				),
			)
		}
	}

	const actionLabel =
		confirm === "ban"
			? t("servers.players.ban", { defaultValue: "Ban" })
			: t("servers.players.kick", { defaultValue: "Kick" })
	const confirmation =
		confirm === "ban"
			? t("servers.players.confirmBan", { defaultValue: "Ban {{name}} from this server?", name })
			: t("servers.players.confirmKick", {
					defaultValue: "Disconnect {{name}} from this server?",
					name,
				})

	return (
		<section className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
			<h3 className="text-sm font-medium">
				{t("servers.players.moderation", { defaultValue: "Player actions" })}
			</h3>
			<div className="flex flex-wrap gap-2">
				<Select<GameMode>
					value={null}
					disabled={send.isPending || confirm !== null}
					onValueChange={(mode) => {
						if (mode) {
							void run(`gamemode ${mode} ${name}`)
						}
					}}
				>
					<SelectTrigger aria-label={t("servers.players.gameMode", { defaultValue: "Game mode" })}>
						<SelectValue
							placeholder={t("servers.players.gameMode", { defaultValue: "Game mode" })}
						/>
					</SelectTrigger>
					<SelectContent>
						{GAME_MODES.map((mode) => {
							return (
								<SelectItem key={mode} value={mode} className="capitalize">
									{mode}
								</SelectItem>
							)
						})}
					</SelectContent>
				</Select>
				<Button
					type="button"
					variant="outline"
					disabled={send.isPending || confirm !== null}
					onClick={() => {
						void run(`effect give ${name} minecraft:instant_health 1 10 true`)
					}}
				>
					{t("servers.players.heal", { defaultValue: "Heal" })}
				</Button>
				<Button
					type="button"
					variant="outline"
					disabled={send.isPending || confirm !== null}
					onClick={() => {
						void run(`effect give ${name} minecraft:saturation 1 10 true`)
					}}
				>
					{t("servers.players.feed", { defaultValue: "Feed" })}
				</Button>
				<Button
					type="button"
					variant="outline"
					disabled={send.isPending}
					onClick={() => {
						setConfirm("kick")
					}}
				>
					{t("servers.players.kick", { defaultValue: "Kick" })}
				</Button>
				<Button
					type="button"
					variant="destructive"
					disabled={send.isPending}
					onClick={() => {
						setConfirm("ban")
					}}
				>
					{t("servers.players.ban", { defaultValue: "Ban" })}
				</Button>
			</div>
			{confirm && (
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 p-3">
					<p className="grow text-sm wrap-anywhere">{confirmation}</p>
					<Button
						type="button"
						variant="outline"
						disabled={send.isPending}
						onClick={() => {
							setConfirm(null)
						}}
					>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						variant="destructive"
						disabled={send.isPending}
						onClick={() => {
							void run(`${confirm} ${name}`)
						}}
					>
						{actionLabel}
					</Button>
				</div>
			)}
		</section>
	)
}

export default PlayerModeration
