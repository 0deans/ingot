import { useTranslation } from "react-i18next"
import { Button } from "@/shared/ui/button"

interface AddonPaginationProps {
	page: number
	hasNext: boolean
	changePage: (page: number) => void
}

const AddonPagination = ({ page, hasNext, changePage }: AddonPaginationProps) => {
	const { t } = useTranslation()
	if (!hasNext && page === 0) {
		return null
	}

	return (
		<div className="flex flex-wrap items-center justify-center gap-2">
			<Button
				type="button"
				variant="outline"
				disabled={page === 0}
				onClick={() => {
					changePage(page - 1)
				}}
				className="min-h-11 pointer-fine:min-h-0"
			>
				{t("servers.addons.previous", { defaultValue: "Previous page" })}
			</Button>
			<span className="px-1 text-xs text-muted-foreground">
				{t("servers.addons.page", { defaultValue: "Page {{page}}", page: page + 1 })}
			</span>
			<Button
				type="button"
				variant="outline"
				disabled={!hasNext}
				onClick={() => {
					changePage(page + 1)
				}}
				className="min-h-11 pointer-fine:min-h-0"
			>
				{t("servers.addons.next", { defaultValue: "Next page" })}
			</Button>
		</div>
	)
}

export default AddonPagination
