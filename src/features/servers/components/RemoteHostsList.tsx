import { Link } from "@tanstack/react-router"
import { RefreshCw, Settings2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import RemoteHostSection from "@/features/servers/components/RemoteHostSection"
import { useRemotePeers } from "@/features/settings/api/remoteApi"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button, buttonVariants } from "@/shared/ui/button"

const RemoteHostsList = () => {
	const { t } = useTranslation()
	const peersQuery = useRemotePeers()

	const peers = peersQuery.data?.peers ?? []

	return (
		<section aria-label={t("servers.remote.pairedHosts")} className="flex min-w-0 flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="min-w-0 text-sm font-semibold text-foreground">
					{t("servers.remote.pairedHosts")}
				</h2>
				<div className="flex shrink-0 flex-wrap items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-label={t("common.refresh")}
						title={t("common.refresh")}
						disabled={peersQuery.isFetching}
						onClick={() => {
							void peersQuery.refetch()
						}}
					>
						<RefreshCw aria-hidden="true" />
						<span className="hidden @sm:inline">{t("common.refresh")}</span>
					</Button>
					<Link
						to="/settings/remote"
						title={t("servers.remote.managePairing")}
						aria-label={t("servers.remote.managePairing")}
						className={buttonVariants({ variant: "outline", size: "sm" })}
					>
						<Settings2 aria-hidden="true" />
						<span className="hidden @sm:inline">{t("servers.remote.managePairing")}</span>
					</Link>
				</div>
			</div>

			{peersQuery.isPending && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.loadingHosts")}
				</p>
			)}

			{peersQuery.isError && (
				<div className="flex flex-col items-start gap-2.5 rounded-xl border border-destructive/30 p-3 text-sm sm:flex-row sm:items-center">
					<p role="alert" className="min-w-0 flex-1 wrap-anywhere text-destructive">
						{getApiErrorMessage(peersQuery.error, t("servers.remote.hostsLoadFailed"))}
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="shrink-0"
						disabled={peersQuery.isFetching}
						onClick={() => {
							void peersQuery.refetch()
						}}
					>
						{t("common.retry")}
					</Button>
				</div>
			)}

			{peersQuery.isSuccess && peers.length === 0 && (
				<p className="rounded-2xl border border-dashed border-border bg-card/45 px-4 py-4 text-xs text-muted-foreground">
					{t("servers.remote.noPairedHosts")}
				</p>
			)}

			{peers.length > 0 && (
				<div className="flex flex-col gap-2.5">
					{peers.map((peer) => {
						return <RemoteHostSection key={peer.peerId} peer={peer} />
					})}
				</div>
			)}
		</section>
	)
}

export default RemoteHostsList
