import { Activity, Clock3, Power, ShieldCheck } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { RemoteActionCategory, RemoteServerSummary } from "@/bindings"
import RemoteGrantBadge from "@/features/servers/components/RemoteGrantBadge"
import { formatList } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"

interface RemoteAccessCardProps {
	server: RemoteServerSummary
	lastContact: string
	mutationsSupported: boolean
}

const groups = [
	{ id: "monitoring", icon: Activity },
	{ id: "controls", icon: Power },
	{ id: "administration", icon: ShieldCheck },
] as const

type AccessGroup = (typeof groups)[number]["id"]

const actionGroup = {
	list: "monitoring",
	viewStatus: "monitoring",
	subscribeMetrics: "monitoring",
	subscribeLogs: "monitoring",
	start: "controls",
	stop: "controls",
	sleep: "controls",
	restart: "controls",
	consoleCommand: "administration",
	playerAdmin: "administration",
} satisfies Record<RemoteActionCategory, AccessGroup>

const RemoteAccessCard = ({ server, lastContact, mutationsSupported }: RemoteAccessCardProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const labels: Record<AccessGroup, string[]> = { monitoring: [], controls: [], administration: [] }
	for (const action of server.supportedActions) {
		labels[actionGroup[action]].push(t(`servers.remote.actions.${action}`))
	}
	const readOnly =
		!mutationsSupported && (labels.controls.length > 0 || labels.administration.length > 0)

	return (
		<section
			aria-label={t("servers.remote.capabilitiesTitle")}
			className="@container flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-sm font-semibold">{t("servers.remote.capabilitiesTitle")}</h2>
				<RemoteGrantBadge grant={server.effectiveGrant} />
			</div>
			<dl className="grid gap-3 text-xs">
				{groups.map(({ id, icon: Icon }) => {
					if (labels[id].length === 0) {
						return null
					}
					return (
						<div
							key={id}
							className="grid items-baseline gap-1 @sm:grid-cols-[minmax(9rem,12rem)_minmax(0,1fr)] @sm:gap-3"
						>
							<dt className="flex items-center gap-2 font-medium">
								<Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
								{t(`servers.remote.accessGroups.${id}`)}
							</dt>
							<dd className="pl-5.5 leading-relaxed wrap-anywhere text-muted-foreground @sm:pl-0">
								{formatList(labels[id], locale)}
							</dd>
						</div>
					)
				})}
			</dl>
			{readOnly && (
				<p className="text-xs text-muted-foreground">
					{t("servers.remote.mutationsUnavailableNotice")}
				</p>
			)}
			<p className="mt-auto flex items-center gap-2 border-t border-border pt-3 text-xs wrap-anywhere text-muted-foreground">
				<Clock3 aria-hidden="true" className="size-3.5 shrink-0" />
				{lastContact}
			</p>
		</section>
	)
}

export default RemoteAccessCard
