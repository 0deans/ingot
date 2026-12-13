import { Link } from "@tanstack/react-router"
import { RefreshCw } from "lucide-react"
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
				<h2 className="text-sm font-semibold text-foreground">{t("servers.remote.pairedHosts")}</h2>
				<div className="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={peersQuery.isFetching}
						onClick={() => {
							void peersQuery.refetch()
						}}
					>
						<RefreshCw aria-hidden="true" />
						{t("common.refresh")}
					</Button>
					<Link
						to="/settings/remote"
						className={buttonVariants({ variant: "outline", size: "sm" })}
					>
						{t("servers.remote.managePairing")}
					</Link>
				</div>
			</div>

			{peersQuery.isPending && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("servers.remote.loadingHosts")}
				</p>
			)}

			{peersQuery.isError && (
				<div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 p-3 text-sm">
					<p role="alert" className="min-w-0 flex-1 wrap-anywhere text-destructive">
						{getApiErrorMessage(peersQuery.error, t("servers.remote.hostsLoadFailed"))}
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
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
