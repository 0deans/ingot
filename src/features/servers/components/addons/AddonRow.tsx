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
		<span className="flex min-w-0 items-start gap-3">
			<span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted/55 text-muted-foreground">
				{icon ? (
					<img src={icon} alt="" loading="lazy" className="size-full object-contain" />
				) : (
					<Package aria-hidden className="size-4" />
				)}
			</span>
			<span className="grid min-w-0 gap-0.5">
				<span className="text-sm font-semibold wrap-anywhere">{name}</span>
				{metadata && (
					<span className="text-xs wrap-anywhere text-muted-foreground">{metadata}</span>
				)}
				{description && (
					<span className="mt-0.5 line-clamp-2 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
						{description}
					</span>
				)}
			</span>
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
						className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
					/>
				</button>
			</li>
		)
	}

	return (
		<li className="grid min-w-0 gap-3 rounded-xl border border-border bg-card/65 p-3 @3xl:grid-cols-[minmax(0,1fr)_auto] @3xl:items-center">
			{identity}
			{actions && (
				<div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-border/70 pt-2 @3xl:border-t-0 @3xl:pt-0">
					{actions}
				</div>
			)}
		</li>
	)
}

export default AddonRow
