import { useTranslation } from "react-i18next"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { Button } from "@/shared/ui/button"

interface AddonRequestStateProps {
	pending: boolean
	error: Error | null
	empty?: boolean
	emptyMessage?: string
	emptyAction?: ReactNode
	retry: () => void
}

const AddonRequestState = ({
	pending,
	error,
	empty,
	emptyMessage,
	emptyAction,
	retry,
}: AddonRequestStateProps) => {
	const { t } = useTranslation()

	if (error) {
		return (
			<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-card p-3">
				<p role="alert" className="min-w-0 flex-1 text-sm wrap-anywhere text-destructive">
					{getApiErrorMessage(
						error,
						t("servers.addons.loadFailed", { defaultValue: "Could not load add-ons." }),
					)}
				</p>
				<Button type="button" variant="outline" onClick={retry}>
					{t("common.retry")}
				</Button>
			</div>
		)
	}

	if (pending) {
		return (
			<p
				role="status"
				className="flex items-center gap-2 rounded-xl border border-border bg-card/65 p-3 text-sm text-muted-foreground"
			>
				<LoaderCircle aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
				{t("common.loading")}
			</p>
		)
	}

	if (empty) {
		return (
			<div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-card/40 p-5 text-center">
				<Package aria-hidden className="size-5 text-muted-foreground" />
				<p className="text-sm text-muted-foreground">
					{emptyMessage ?? t("common.noResults", { defaultValue: "No results found." })}
				</p>
				{emptyAction}
			</div>
		)
	}

	return null
}

export default AddonRequestState
import { LoaderCircle, Package } from "lucide-react"
import type { ReactNode } from "react"
