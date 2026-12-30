import { Boxes, User } from "lucide-react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { useShallow } from "zustand/react/shallow"
import { AccountAvatar } from "@/features/accounts/AccountAvatar"
import { useActiveAccount } from "@/features/accounts/useActiveAccount"
import NotificationBellButton from "@/features/shell/components/notifications/NotificationBellButton"
import UpdatePillButton from "@/features/shell/components/UpdatePillButton"
import { useShellRunningProcesses } from "@/features/shell/hooks/useShellRunningProcesses"
import { findNavItem } from "@/features/shell/navigation"
import {
	isAnchoredOverlayOpen,
	useShellOverlayStore,
} from "@/features/shell/stores/useShellOverlayStore"
import { cn } from "@/shared/lib/utils"
import { useAppUpdateStore } from "@/shared/stores/useAppUpdateStore"
import {
	countUnreadNotifications,
	hasUnreadByLevel,
	useNotificationStore,
} from "@/shared/stores/useNotificationStore"

interface MobileTopBarProps {
	currentPath: string
	layoutKey: string
}

const MobileTopBar = ({ currentPath, layoutKey }: MobileTopBarProps) => {
	const { t } = useTranslation()
	const { activeAccount } = useActiveAccount()
	const { runningProcesses } = useShellRunningProcesses()
	const activeProcessesCount = runningProcesses.length
	const notifications = useNotificationStore((s) => {
		return s.notifications
	})
	const { activeOverlay, toggleAnchored } = useShellOverlayStore(
		useShallow((s) => {
			return {
				activeOverlay: s.activeOverlay,
				toggleAnchored: s.toggleAnchored,
			}
		}),
	)

	const { availableUpdate, dismissed } = useAppUpdateStore(
		useShallow((s) => {
			return {
				availableUpdate: s.availableUpdate,
				dismissed: s.dismissed,
			}
		}),
	)

	const notificationsOpen = isAnchoredOverlayOpen(activeOverlay, "notifications", layoutKey)
	const updateOpen = isAnchoredOverlayOpen(activeOverlay, "update", layoutKey)
	const processesOpen = isAnchoredOverlayOpen(activeOverlay, "processes", layoutKey)
	const accountOpen = isAnchoredOverlayOpen(activeOverlay, "account", layoutKey)
	const showUpdatePill = availableUpdate !== null && !dismissed
	const unreadCount = useMemo(() => {
		return countUnreadNotifications(notifications)
	}, [notifications])
	const hasUnreadError = useMemo(() => {
		return hasUnreadByLevel(notifications, "error")
	}, [notifications])
	const hasUnreadWarning = useMemo(() => {
		return hasUnreadByLevel(notifications, "warning")
	}, [notifications])

	const currentItem = findNavItem(currentPath)
	const currentItemLabel = t(currentItem.labelKey)
	const launcherSubtitle = t("shell.launcherSubtitle")
	const accountAriaLabel = activeAccount
		? t("shell.switchAccountAria", { username: activeAccount.username })
		: t("accounts.empty.signIn")

	return (
		<header className="relative z-50 flex shrink-0 items-center justify-between gap-2 border-b border-border bg-sidebar/85 px-3.5 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2.5 backdrop-blur-xl">
			<div className="flex min-w-0 items-center gap-2.5">
				<div className="flex size-7 shrink-0 items-center justify-center rounded-xl bg-primary/18 text-primary ring-1 ring-primary/30">
					<Boxes className="size-3.5" />
				</div>
				<div className="min-w-0">
					<p
						title={currentItemLabel}
						className="truncate text-[13.5px] font-semibold text-foreground"
					>
						{currentItemLabel}
					</p>
					<p title={launcherSubtitle} className="truncate text-[10px] text-muted-foreground">
						{launcherSubtitle}
					</p>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-2">
				<UpdatePillButton
					visible={showUpdatePill}
					version={availableUpdate?.version ?? ""}
					open={updateOpen}
					size="md"
					onClick={(event) => {
						toggleAnchored("update", layoutKey, event.currentTarget)
					}}
				/>

				<button
					type="button"
					onClick={(event) => {
						toggleAnchored("processes", layoutKey, event.currentTarget)
					}}
					data-overlay-trigger="processes"
					aria-label={t("shell.toggleActiveProcesses")}
					aria-expanded={processesOpen}
					aria-haspopup="dialog"
					className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-foreground/5 px-2.5 text-[11px] font-medium whitespace-nowrap text-foreground transition-colors hover:bg-foreground/10"
				>
					<span
						className={cn(
							"size-1.5 shrink-0 rounded-full",
							activeProcessesCount > 0 ? "animate-pulse bg-primary" : "bg-muted-foreground",
						)}
					/>
					<span className="tabular-nums">{activeProcessesCount}</span>
				</button>

				<NotificationBellButton
					open={notificationsOpen}
					unreadCount={unreadCount}
					hasUnreadError={hasUnreadError}
					hasUnreadWarning={hasUnreadWarning}
					size="md"
					onClick={(event) => {
						toggleAnchored("notifications", layoutKey, event.currentTarget)
					}}
				/>

				<button
					type="button"
					onClick={(event) => {
						toggleAnchored("account", layoutKey, event.currentTarget)
					}}
					aria-label={accountAriaLabel}
					aria-expanded={accountOpen}
					aria-haspopup="dialog"
					className={cn(
						"flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full shadow-inner ring-1 ring-border",
						!activeAccount && "bg-foreground/10 text-muted-foreground",
					)}
				>
					{activeAccount ? (
						<AccountAvatar account={activeAccount} className="size-full rounded-full text-[11px]" />
					) : (
						<User className="size-4" />
					)}
				</button>
			</div>
		</header>
	)
}

export default MobileTopBar
