import { Copy } from "lucide-react"
import { useTranslation } from "react-i18next"
import { getLocalServerAddress } from "@/features/servers/serverModel"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface LocalServerEndpoint {
	port: number
	host?: string
	address?: never
}

interface PublicServerEndpoint {
	address: string
	port?: never
	host?: never
}

type ServerAddressProps = (LocalServerEndpoint | PublicServerEndpoint) & {
	name: string
}

const ServerAddress = ({ name, port, host, address: publicAddress }: ServerAddressProps) => {
	const { t } = useTranslation()
	const hostLabel = host?.includes(":") && !host.startsWith("[") ? `[${host}]` : host
	const localAddress = port === undefined ? "" : getLocalServerAddress(port)
	const address = publicAddress ?? (hostLabel ? `${hostLabel}:${port}` : localAddress)
	const label = t("servers.copyAddress", { address })

	const handleCopy = async () => {
		try {
			await navigator.clipboard.writeText(address)
			toast.success(t("common.copied"))
		} catch {
			toast.error(t("common.copyFailed"))
		}
	}

	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			aria-label={label}
			onClick={() => {
				void handleCopy()
			}}
			className={cn(
				"h-auto min-h-11 w-full min-w-0 px-2.5 py-1.5 text-left whitespace-normal active:not-aria-[haspopup]:scale-100",
				host && "hover:rounded-none",
			)}
		>
			<span className="flex w-full min-w-0 items-center justify-between gap-3 motion-safe:transition-transform motion-safe:group-active/button:scale-[0.98]">
				<span className="grid min-w-0 flex-1 gap-0.5 text-xs">
					<span title={name} className="truncate leading-tight">
						{name}
					</span>
					<span title={address} className="truncate font-mono leading-tight text-muted-foreground">
						{address}
					</span>
				</span>
				<Copy aria-hidden="true" className="shrink-0 text-muted-foreground" />
			</span>
		</Button>
	)
}

export default ServerAddress
