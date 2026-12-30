import {
	ArrowUpRight,
	CircleCheckIcon,
	InfoIcon,
	OctagonXIcon,
	TriangleAlertIcon,
	X,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { cn } from "@/shared/lib/utils"
import {
	formatNotificationTimeAgo,
	type NotificationCategory,
	type NotificationItem,
	type NotificationLevel,
} from "@/shared/stores/useNotificationStore"

type CategoryLabelKey =
	| "shell.notifications.categories.instance"
	| "shell.notifications.categories.server"
	| "shell.notifications.categories.download"
	| "shell.notifications.categories.auth"
	| "shell.notifications.categories.system"

const CATEGORY_LABEL_KEYS: Record<NotificationCategory, CategoryLabelKey> = {
	instance: "shell.notifications.categories.instance",
	server: "shell.notifications.categories.server",
	download: "shell.notifications.categories.download",
	auth: "shell.notifications.categories.auth",
	system: "shell.notifications.categories.system",
}

const LEVEL_BADGE_CLASS: Record<NotificationLevel, string> = {
	success: "border-emerald-500/30 bg-emerald-500/14 text-emerald-600 dark:text-emerald-300",
	error: "border-rose-500/30 bg-rose-500/14 text-rose-600 dark:text-rose-300",
	warning: "border-amber-500/30 bg-amber-500/14 text-amber-600 dark:text-amber-300",
	info: "border-sky-500/30 bg-sky-500/14 text-sky-600 dark:text-sky-300",
}

const LEVEL_DOT_CLASS: Record<NotificationLevel, string> = {
	success: "bg-emerald-400",
	error: "bg-rose-400",
	warning: "bg-amber-400",
	info: "bg-sky-400",
}

interface NotificationLevelIconProps {
	level: NotificationLevel
}

const NotificationLevelIcon = ({ level }: NotificationLevelIconProps) => {
	if (level === "success") {
		return <CircleCheckIcon className="size-3.5" aria-hidden="true" />
	}
	if (level === "error") {
		return <OctagonXIcon className="size-3.5" aria-hidden="true" />
	}
	if (level === "warning") {
		return <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
	}
	return <InfoIcon className="size-3.5" aria-hidden="true" />
}

interface NotificationFeedItemProps {
	item: NotificationItem
	onMarkRead: (id: string) => void
	onDismiss: (id: string) => void
	onNavigateAction: (id: string, route: string) => void
}

const NotificationFeedItem = ({
	item,
	onMarkRead,
	onDismiss,
	onNavigateAction,
}: NotificationFeedItemProps) => {
	const { t } = useTranslation()
	const timeAgo = formatNotificationTimeAgo(item.createdAt, undefined, t)
	const categoryLabel = t(CATEGORY_LABEL_KEYS[item.category])

	return (
		<div
			onClick={() => {
				if (!item.read) {
					onMarkRead(item.id)
				}
			}}
			className={cn(
				"group/notif relative flex flex-col gap-1.5 rounded-xl border px-3 py-2.5 transition-colors",
				item.read
					? "border-border/70 bg-foreground/2 hover:bg-foreground/5"
					: "border-primary/25 bg-primary/6 hover:bg-primary/10",
			)}
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 flex-1 items-center gap-1.5">
					<div
						className={cn(
							"flex size-6 shrink-0 items-center justify-center rounded-md border",
							LEVEL_BADGE_CLASS[item.level],
						)}
					>
						<NotificationLevelIcon level={item.level} />
					</div>
					{!item.read ? (
						<span
							aria-label={t("shell.notifications.unreadDotAria")}
							className={cn("size-1.5 shrink-0 rounded-full", LEVEL_DOT_CLASS[item.level])}
						/>
					) : null}
					<span
						title={categoryLabel}
						className="shrink-0 rounded bg-foreground/8 px-1.5 py-0.5 text-[9.5px] font-semibold whitespace-nowrap text-muted-foreground"
					>
						{categoryLabel}
					</span>
					<span
						title={timeAgo}
						className="min-w-0 truncate text-[10px] text-muted-foreground tabular-nums"
					>
						{timeAgo}
					</span>
				</div>

				<button
					type="button"
					aria-label={t("shell.notifications.dismissItemAria", { title: item.title })}
					onClick={(event) => {
						event.stopPropagation()
						onDismiss(item.id)
					}}
					className="flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-70 transition-all hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 sm:opacity-0 sm:group-hover/notif:opacity-100"
				>
					<X className="size-3" />
				</button>
			</div>

			<div className="min-w-0">
				<p
					title={item.title}
					className="line-clamp-2 text-[12px] leading-snug font-semibold wrap-break-word text-popover-foreground"
				>
					{item.title}
				</p>
				{item.message ? (
					<p
						title={item.message}
						className="mt-0.5 line-clamp-2 text-[11px] leading-snug wrap-break-word text-muted-foreground"
					>
						{item.message}
					</p>
				) : null}

				{item.action ? (
					<button
						type="button"
						title={item.action.label}
						onClick={(event) => {
							event.stopPropagation()
							if (item.action) {
								onNavigateAction(item.id, item.action.route)
							}
						}}
						className="mt-2 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border border-border bg-foreground/6 px-2.5 py-1 text-[10.5px] font-semibold whitespace-nowrap text-foreground transition-colors hover:border-primary/40 hover:bg-primary/14 hover:text-primary"
					>
						<span className="min-w-0 truncate">{item.action.label}</span>
						<ArrowUpRight className="size-3 shrink-0" />
					</button>
				) : null}
			</div>
		</div>
	)
}

export default NotificationFeedItem
