import { useIsMutating, useQueryClient } from "@tanstack/react-query"
import { ArrowUpRight, Globe, LoaderCircle } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import {
	serverTunnelKeys,
	usePlayitStatus,
	useStartPlayitTunnel,
	useStopPlayitTunnel,
} from "@/features/servers/api/serverTransferAndTunnelApi"
import ServerAddress from "@/features/servers/components/ServerAddress"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ContentStateTransition from "@/shared/components/motion/ContentStateTransition"
import { Button } from "@/shared/ui/button"

interface ServerTunnelSharingProps {
	server: Pick<ServerConfig, "port" | "playitSecretKey">
}

const ServerTunnelSharing = ({ server }: ServerTunnelSharingProps) => {
	const { t } = useTranslation()
	const client = useQueryClient()
	const status = usePlayitStatus()
	const start = useStartPlayitTunnel()
	const stop = useStopPlayitTunnel()
	const filter = { mutationKey: serverTunnelKeys.control() }
	const pending = useIsMutating(filter) > 0

	const tunnel = status.data
	const running = tunnel?.isRunning ?? false
	const address = running && tunnel?.publicAddress
	const claimUrl =
		running &&
		tunnel?.status === "claiming" &&
		tunnel.claimUrl?.startsWith("https://playit.gg/claim/")
			? tunnel.claimUrl
			: null
	const needsTunnel = running && tunnel?.status === "no_tunnel"
	const error = start.error ?? stop.error ?? status.error
	const loading = pending || status.isPending
	const contentState = error ? "error" : (tunnel?.status ?? "loading")
	const toggle = () => {
		if (!tunnel || client.isMutating(filter) > 0) {
			return
		}
		start.reset()
		stop.reset()
		if (running) {
			stop.mutate()
			return
		}
		start.mutate(server.playitSecretKey)
	}

	return (
		<section className="grid min-w-0 gap-2 rounded-xl border border-border bg-background/40 p-3">
			<div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
				<h3 className="flex items-center gap-2 text-xs font-medium">
					<Globe aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					{t("servers.tunnel.title", { defaultValue: "Public sharing" })}
				</h3>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={pending || !tunnel}
					onClick={toggle}
				>
					{loading && <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />}
					{running
						? t("servers.tunnel.stop", { defaultValue: "Stop tunnel" })
						: t("servers.tunnel.start", { defaultValue: "Start tunnel" })}
				</Button>
			</div>
			<ContentStateTransition stateKey={contentState} className="grid min-w-0 gap-2">
				{address ? (
					<div className="rounded-lg bg-muted/40">
						<ServerAddress
							name={t("servers.tunnel.publicAddress", { defaultValue: "Playit public address" })}
							address={address}
						/>
					</div>
				) : null}
				{claimUrl && (
					<a
						href={claimUrl}
						target="_blank"
						rel="noreferrer"
						className="inline-flex w-fit items-center gap-1.5 rounded-lg bg-muted/40 px-2.5 py-2 text-xs font-medium text-primary hover:underline"
					>
						{t("servers.tunnel.claim", { defaultValue: "Link your Playit account" })}
						<ArrowUpRight aria-hidden="true" className="size-3.5" />
					</a>
				)}
				{(address || needsTunnel) && (
					<p className="text-xs text-muted-foreground">
						{needsTunnel
							? t("servers.tunnel.create", {
									defaultValue:
										"The Playit agent is online, but it has no tunnel. Create one for local port {{port}} using an assignable agent.",
									port: server.port,
								})
							: t("servers.tunnel.target", {
									defaultValue:
										"Check that the Playit tunnel points to this server’s local port ({{port}}).",
									port: server.port,
								})}{" "}
						<a
							href={
								needsTunnel
									? "https://playit.gg/account/setup/new-tunnel"
									: "https://playit.gg/account/tunnels"
							}
							target="_blank"
							rel="noreferrer"
							className="text-primary hover:underline"
						>
							{needsTunnel
								? t("servers.tunnel.createLink", { defaultValue: "Create tunnel" })
								: t("servers.tunnel.manage", { defaultValue: "Manage tunnels" })}
						</a>
					</p>
				)}
				{!running && !pending && !error && !status.isPending && (
					<p className="text-xs text-muted-foreground">
						{t("servers.tunnel.description", {
							defaultValue: "Use Playit to share the server outside your local network.",
						})}
					</p>
				)}
				{!error &&
					((pending && !address && !claimUrl && !needsTunnel) ||
						status.isPending ||
						(running && !address && !claimUrl && !needsTunnel && tunnel?.status !== "error")) && (
						<p role="status" className="text-xs text-muted-foreground">
							{tunnel?.message ??
								t("servers.tunnel.connecting", { defaultValue: "Checking tunnel status…" })}
						</p>
					)}
				{(error || tunnel?.status === "error") && (
					<div className="flex flex-wrap items-center gap-2">
						<p role="alert" className="text-xs wrap-anywhere text-destructive">
							{getApiErrorMessage(
								error ?? tunnel?.message,
								t("servers.tunnel.failed", { defaultValue: "Could not update the Playit tunnel." }),
							)}
						</p>
						{status.isError && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => {
									void status.refetch()
								}}
							>
								{t("common.retry")}
							</Button>
						)}
					</div>
				)}
			</ContentStateTransition>
		</section>
	)
}

export default ServerTunnelSharing
