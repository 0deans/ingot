import { useTranslation } from "react-i18next"
import type { RemoteServerLifecycleState } from "@/bindings"
import { cn } from "@/shared/lib/utils"

interface RemoteStatusBadgeProps {
	status: RemoteServerLifecycleState
}

const RemoteStatusBadge = ({ status }: RemoteStatusBadgeProps) => {
	const { t } = useTranslation()

	return (
		<span
			className={cn(
				"inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-full border border-border bg-foreground/5 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground",
				status === "running" && "border-primary/25 bg-primary/10 text-primary",
				status === "sleeping" &&
					"border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-300",
				(status === "starting" || status === "stopping" || status === "stale") &&
					"border-warning/25 bg-warning/10 text-warning",
				status === "unavailable" && "border-destructive/30 bg-destructive/10 text-destructive",
			)}
		>
			<span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
			{t(`servers.remote.status.${status}`)}
		</span>
	)
}

export default RemoteStatusBadge
