import { RefreshCw } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { ServerConfig } from "@/bindings"
import { useLanEndpoints } from "@/features/servers/api/serversApi"
import ServerAddress from "@/features/servers/components/ServerAddress"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"

interface ServerConnectionAddressesProps {
	server: Pick<ServerConfig, "port" | "core" | "sleepEnabled">
	heading: ReactNode
	action?: ReactNode
}

const ServerConnectionAddresses = ({ server, heading, action }: ServerConnectionAddressesProps) => {
	const { t } = useTranslation()
	const networks = useLanEndpoints()
	const { port, core, sleepEnabled } = server
	let ipv6Port: number | undefined
	if (core === "bedrock") {
		ipv6Port = Math.min(port + 1, 65535)
	} else if (core !== "pumpkin" && sleepEnabled === false) {
		ipv6Port = port
	}

	const endpoints =
		networks.data?.flatMap((endpoint) => {
			const endpointPort = endpoint.host.includes(":") ? ipv6Port : port
			if (endpointPort === undefined) {
				return []
			}

			return [{ ...endpoint, port: endpointPort }]
		}) ?? []

	return (
		<div className="flex min-w-0 flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
				{heading}
				<div className="ml-auto flex flex-wrap items-center gap-1.5">
					<Button
						type="button"
						variant="outline"
						size="icon-sm"
						className="pointer-coarse:size-11"
						aria-label={t("servers.addresses.refresh", {
							defaultValue: "Refresh network addresses",
						})}
						disabled={networks.isFetching}
						onClick={() => {
							void networks.refetch()
						}}
					>
						<RefreshCw
							aria-hidden="true"
							className={networks.isFetching ? "motion-safe:animate-spin" : undefined}
						/>
					</Button>
					{action}
				</div>
			</div>
			<div className="rounded-lg border border-border bg-background/40">
				<ServerAddress
					name={t("servers.addresses.thisDevice", { defaultValue: "This device" })}
					port={port}
				/>
			</div>
			<div className="flex flex-col gap-2">
				<h3 className="text-xs font-medium">
					{t("servers.addresses.networks", { defaultValue: "Network addresses" })}
				</h3>
				{networks.isPending && (
					<p role="status" className="text-xs">
						{t("common.loading")}
					</p>
				)}
				{networks.isError && (
					<p role="alert" className="text-xs text-destructive">
						{getApiErrorMessage(
							networks.error,
							t("servers.addresses.failed", {
								defaultValue: "Could not discover network addresses.",
							}),
						)}
					</p>
				)}
				{networks.isSuccess && endpoints.length === 0 && (
					<p className="text-xs text-muted-foreground">
						{t("servers.addresses.empty", { defaultValue: "No network address is available." })}
					</p>
				)}
				{endpoints.length > 0 && (
					<>
						<p className="text-xs text-muted-foreground">
							{t("servers.addresses.choose", {
								defaultValue:
									"Use an address on a network both devices can reach. VPN and virtual adapters may also appear.",
							})}
						</p>
						<div className="rounded-lg border border-border bg-background/40">
							<ul className="custom-scrollbar scroll-fade-y-sm max-h-56 divide-y divide-border overflow-y-auto">
								{endpoints.map(({ interfaceName, host, port: endpointPort }) => {
									return (
										<li key={JSON.stringify([interfaceName, host])}>
											<ServerAddress name={interfaceName} host={host} port={endpointPort} />
										</li>
									)
								})}
							</ul>
						</div>
					</>
				)}
			</div>
		</div>
	)
}

export default ServerConnectionAddresses
