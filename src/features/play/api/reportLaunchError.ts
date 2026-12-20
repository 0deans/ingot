import { getApiErrorMessage, isApiError } from "@/shared/api/apiError"
import { i18n } from "@/shared/i18n/i18n"
import { notifyBackgroundEvent } from "@/shared/lib/notify"

interface ReportLaunchErrorContext {
	instanceId?: string
	instanceName?: string
}

export const reportLaunchError = (error: unknown, context?: ReportLaunchErrorContext) => {
	if (isApiError(error) && error.kind === "cancelled") {
		return
	}
	const fallbackTitle = i18n.t("instanceDetail.launchError")
	const title = context?.instanceName ? `${context.instanceName}: ${fallbackTitle}` : fallbackTitle
	const message = getApiErrorMessage(error, fallbackTitle)
	notifyBackgroundEvent({
		title,
		message,
		level: "error",
		category: "instance",
		action: context?.instanceId
			? {
					label: i18n.t("play.contextMenu.viewLogs"),
					route: `/instances/${context.instanceId}/logs`,
				}
			: undefined,
	})
}
