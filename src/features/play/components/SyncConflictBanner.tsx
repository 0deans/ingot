import { ShieldAlert } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useResolveSyncConflict } from "@/features/instance-detail/api/instanceSyncApi"
import type { PendingSyncConflict } from "@/features/play/hooks/usePlayInstanceActions"
import { getApiErrorMessage } from "@/shared/api/apiError"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { Button } from "@/shared/ui/button"
import { toast } from "@/shared/ui/sonner"

interface SyncConflictBannerProps {
	open: boolean
	conflict: PendingSyncConflict | null
	onResolved: (conflict: PendingSyncConflict) => void
	onDismiss: () => void
}

const SyncConflictBanner = ({ open, conflict, onResolved, onDismiss }: SyncConflictBannerProps) => {
	const { t } = useTranslation()
	const { mutateAsync: mutateResolveSync, isPending } = useResolveSyncConflict()

	const handleResolve = async (resolution: "use_local" | "use_shared") => {
		if (!conflict || !open) {
			return
		}
		try {
			await mutateResolveSync({ instanceId: conflict.instance.id, resolution })
			onResolved(conflict)
		} catch (err: unknown) {
			toast.error(t("instanceSettings.sync.resolveError"), {
				description: getApiErrorMessage(err, t("instanceSettings.sync.resolveError")),
			})
		}
	}

	const heading = conflict ? t("play.syncConflict.title", { name: conflict.instance.name }) : ""

	return (
		<AnimatedCollapse show={open}>
			{conflict ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs">
					<div className="flex min-w-0 flex-1 items-start gap-2.5">
						<ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
						<div className="min-w-0">
							<p
								title={heading}
								className="line-clamp-2 font-semibold wrap-break-word text-foreground"
							>
								{heading}
							</p>
							<p className="text-[11px] text-muted-foreground">{t("play.syncConflict.subtitle")}</p>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={isPending || !open}
							onClick={() => {
								void handleResolve("use_local")
							}}
							className="h-auto rounded-lg border-border bg-background/80 px-2.5 py-1 text-[11px] font-semibold text-foreground hover:bg-background"
						>
							{t("play.syncConflict.useLocal")}
						</Button>
						<Button
							type="button"
							size="xs"
							disabled={isPending || !open}
							onClick={() => {
								void handleResolve("use_shared")
							}}
							className="h-auto rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500/90"
						>
							{t("play.syncConflict.useShared")}
						</Button>
						<Button
							type="button"
							size="xs"
							variant="ghost"
							onClick={onDismiss}
							className="h-auto rounded-lg px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
						>
							{t("common.cancel")}
						</Button>
					</div>
				</div>
			) : null}
		</AnimatedCollapse>
	)
}

export default SyncConflictBanner
