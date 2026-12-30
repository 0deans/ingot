import { useTranslation } from "react-i18next"
import type { RemoteGrantLevel } from "@/bindings"
import { cn } from "@/shared/lib/utils"

interface RemoteGrantBadgeProps {
	grant: RemoteGrantLevel
}

const RemoteGrantBadge = ({ grant }: RemoteGrantBadgeProps) => {
	const { t } = useTranslation()

	return (
		<span
			className={cn(
				"inline-flex max-w-full shrink-0 items-center rounded-full border border-border bg-foreground/5 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-muted-foreground",
				grant === "admin" &&
					"border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
				grant === "operate" && "border-primary/25 bg-primary/10 text-primary",
			)}
		>
			{t(`settings.remote.devices.grants.${grant}`)}
		</span>
	)
}

export default RemoteGrantBadge
