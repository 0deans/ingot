import { ChevronRight, Package } from "lucide-react"
import type { ReactNode } from "react"
import { getAddonPageUrl } from "@/features/servers/components/addons/addonModel"

interface AddonIdentity {
	name: string
	metadata?: string
	description?: string | null
	iconUrl?: string | null
}

type AddonRowProps = AddonIdentity &
	(
		| { onOpen: () => void; disabled?: boolean; actions?: never }
		| { onOpen?: never; disabled?: never; actions?: ReactNode }
	)

const AddonRow = ({
	name,
	metadata,
	description,
	iconUrl,
	actions,
	onOpen,
	disabled,
}: AddonRowProps) => {
	const icon = getAddonPageUrl(iconUrl)
	const identity = (
		<span className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
			<span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted/55 text-muted-foreground">
				{icon ? (
					<img src={icon} alt="" loading="lazy" className="size-full object-contain" />
				) : (
					<Package aria-hidden className="size-4" />
				)}
			</span>
			<span className="grid min-w-0 gap-0.5">
				<span title={name} className="truncate text-sm font-semibold">
					{name}
				</span>
				{metadata && (
					<span title={metadata} className="truncate text-xs text-muted-foreground">
						{metadata}
					</span>
				)}
			</span>
			{description && (
				<span
					title={description}
					className="col-span-full line-clamp-2 text-xs leading-relaxed wrap-break-word text-muted-foreground @3xl:col-start-2"
				>
					{description}
				</span>
			)}
		</span>
	)

	if (onOpen) {
		return (
			<li className="min-w-0">
				<button
					type="button"
					aria-label={name}
					disabled={disabled}
					onClick={onOpen}
					className="group flex h-full w-full cursor-pointer items-start justify-between gap-2 rounded-xl border border-border bg-card/65 p-3 text-left transition-colors hover:border-foreground/20 hover:bg-muted/35 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-60 motion-reduce:transition-none"
				>
					{identity}
					<ChevronRight
						aria-hidden
						className="mt-3 size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
					/>
				</button>
			</li>
		)
	}

	return (
		<li className="grid min-w-0 gap-3 rounded-xl border border-border bg-card/65 p-3 @3xl:grid-cols-[minmax(0,1fr)_auto] @3xl:items-start">
			{identity}
			{actions && (
				<div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-border/70 pt-2 @3xl:min-h-10 @3xl:border-t-0 @3xl:pt-0 @max-3xl:[&>button]:flex-auto @max-3xl:[&>button]:text-xs">
					{actions}
				</div>
			)}
		</li>
	)
}

export default AddonRow
