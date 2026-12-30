import { useTranslation } from "react-i18next"
import type { ServerRuntimeStatus } from "@/features/servers/serverModel"
import { cn } from "@/shared/lib/utils"

interface ServerStatusBadgeProps {
	status: ServerRuntimeStatus
}

const ServerStatusBadge = ({ status }: ServerStatusBadgeProps) => {
	const { t } = useTranslation()

	return (
		<span
			className={cn(
				"inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-full border border-border bg-foreground/5 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground",
				status === "running" && "border-primary/25 bg-primary/10 text-primary",
				status === "sleeping" &&
					"border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-300",
				(status === "starting" || status === "stopping") &&
					"border-warning/25 bg-warning/10 text-warning",
			)}
		>
			<span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
			{t(`servers.status.${status}`)}
		</span>
	)
}

export default ServerStatusBadge
