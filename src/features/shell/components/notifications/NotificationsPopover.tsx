import { Bell } from "lucide-react"
import { AnimatePresence, motion, type Transition } from "motion/react"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import NotificationFeedItem from "@/features/shell/components/notifications/NotificationFeedItem"
import NotificationPopoverHeader, {
	type NotificationFilter,
} from "@/features/shell/components/notifications/NotificationPopoverHeader"
import {
	resolveCenteredTitlebarPopoverStyle,
	type PopoverAnchorRect,
} from "@/features/shell/components/popovers/AccountSwitcherPopover"
import AnimatedHeight from "@/shared/components/motion/AnimatedHeight"
import { cn } from "@/shared/lib/utils"
import {
	countUnreadNotifications,
	type NotificationItem,
} from "@/shared/stores/useNotificationStore"

interface NotificationsPopoverProps {
	open: boolean
	anchorRect: PopoverAnchorRect | null
	notifications: NotificationItem[]
	onClose: () => void
	onMarkRead: (id: string) => void
	onMarkAllRead: () => void
	onDismiss: (id: string) => void
	onClearAll: () => void
	onNavigateAction: (id: string, route: string) => void
}

const POPOVER_TRANSITION: Transition = { duration: 0.16, ease: "easeOut" }
const EMPTY_STATE_TRANSITION: Transition = { duration: 0.14, ease: "easeOut" }
const LIST_FADE_TRANSITION: Transition = { duration: 0.12, ease: "easeOut" }
const ITEM_TRANSITION: Transition = { duration: 0.16, ease: "easeOut" }

const NotificationsPopover = ({
	open,
	anchorRect,
	notifications,
	onClose,
	onMarkRead,
	onMarkAllRead,
	onDismiss,
	onClearAll,
	onNavigateAction,
}: NotificationsPopoverProps) => {
	const { t } = useTranslation()
	const [filter, setFilter] = useState<NotificationFilter>("all")

	const unreadCount = useMemo(() => {
		return countUnreadNotifications(notifications)
	}, [notifications])

	const filteredItems = useMemo(() => {
		if (filter === "unread") {
			return notifications.filter((item) => {
				return !item.read
			})
		}
		return notifications
	}, [filter, notifications])

	useEffect(() => {
		if (!open) {
			return
		}
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				onClose()
			}
		}
		window.addEventListener("keydown", handleKeyDown)
		return () => {
			window.removeEventListener("keydown", handleKeyDown)
		}
	}, [open, onClose])

	const anchoredStyle = resolveCenteredTitlebarPopoverStyle(anchorRect, 432)
	const fallbackClass = anchoredStyle ? "" : "top-11 right-3"
	const emptyHeading =
		filter === "unread" && notifications.length > 0
			? t("shell.notifications.emptyUnread")
			: t("shell.notifications.emptyAll")

	return (
		<AnimatePresence>
			{open ? (
				<div className="dialog-below-titlebar fixed inset-x-0 bottom-0 z-60">
					<motion.button
						type="button"
						aria-label={t("shell.notifications.closeAria")}
						onClick={onClose}
						initial={{ opacity: 0 }}
						animate={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: 0.16 }}
						className="dialog-below-titlebar fixed inset-x-0 bottom-0 cursor-default bg-black/35 md:bg-black/25"
					/>
					<motion.div
						role="dialog"
						aria-label={t("shell.notifications.centerAria")}
						style={anchoredStyle}
						initial={{ opacity: 0, y: -8, scale: 0.97 }}
						animate={{ opacity: 1, y: 0, scale: 1 }}
						exit={{ opacity: 0, y: -8, scale: 0.97 }}
						transition={POPOVER_TRANSITION}
						className={cn(
							"ingot-glass-elevated fixed z-60 flex w-[min(27rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl",
							fallbackClass,
						)}
					>
						<NotificationPopoverHeader
							totalCount={notifications.length}
							unreadCount={unreadCount}
							filter={filter}
							onFilterChange={setFilter}
							onMarkAllRead={onMarkAllRead}
							onClearAll={onClearAll}
							onClose={onClose}
						/>

						<AnimatedHeight>
							<div className="custom-scrollbar max-h-[min(62dvh,22rem)] overflow-x-hidden overflow-y-auto p-2">
								<AnimatePresence initial={false} mode="wait">
									{filteredItems.length === 0 ? (
										<motion.div
											key="empty"
											initial={{ opacity: 0, y: -4 }}
											animate={{ opacity: 1, y: 0 }}
											exit={{ opacity: 0, y: -4 }}
											transition={EMPTY_STATE_TRANSITION}
											className="flex flex-col items-center justify-center px-4 py-9 text-center"
										>
											<Bell className="mb-2 size-6 text-muted-foreground/55" />
											<p className="text-[12.5px] font-medium text-popover-foreground">
												{emptyHeading}
											</p>
											<p className="mt-0.5 max-w-64 text-[11px] text-muted-foreground">
												{t("shell.notifications.emptyDescription")}
											</p>
										</motion.div>
									) : (
										<motion.div
											key="list"
											initial={{ opacity: 0 }}
											animate={{ opacity: 1 }}
											exit={{ opacity: 0 }}
											transition={LIST_FADE_TRANSITION}
											className="flex flex-col gap-1.5"
										>
											<AnimatePresence initial={false} mode="popLayout">
												{filteredItems.map((item) => {
													return (
														<motion.div
															key={item.id}
															layout
															initial={{ opacity: 0, y: -6, scale: 0.97 }}
															animate={{ opacity: 1, y: 0, scale: 1 }}
															exit={{ opacity: 0, scale: 0.96, y: -4 }}
															transition={ITEM_TRANSITION}
														>
															<NotificationFeedItem
																item={item}
																onMarkRead={onMarkRead}
																onDismiss={onDismiss}
																onNavigateAction={onNavigateAction}
															/>
														</motion.div>
													)
												})}
											</AnimatePresence>
										</motion.div>
									)}
								</AnimatePresence>
							</div>
						</AnimatedHeight>
					</motion.div>
				</div>
			) : null}
		</AnimatePresence>
	)
}

export default NotificationsPopover
