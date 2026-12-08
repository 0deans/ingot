import { getApiErrorMessage, isApiError } from "@/shared/api/apiError"
import { i18n } from "@/shared/i18n/i18n"
import { toast } from "@/shared/ui/sonner"

export const reportLaunchError = (error: unknown) => {
	if (isApiError(error) && error.kind === "cancelled") {
		return
	}
	const title = i18n.t("instanceDetail.launchError")
	toast.error(title, { description: getApiErrorMessage(error, title) })
}
