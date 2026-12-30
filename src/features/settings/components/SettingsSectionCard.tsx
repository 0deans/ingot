import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { cn } from "@/shared/lib/utils"
import { Switch } from "@/shared/ui/switch"

interface SettingsSectionCardRootProps {
	className?: string
	children: ReactNode
}

interface SettingsSectionCardSlotProps {
	className?: string
	children: ReactNode
}

interface SettingsSectionCardHeadingProps {
	icon: LucideIcon
	title: string
	description?: string
}

interface SettingsSectionCardRowProps {
	title: string
	description?: string
	layout?: "inline" | "stack"
	children: ReactNode
	footer?: ReactNode
}

interface SettingsSectionCardOverrideToggleProps {
	label: string
	checked: boolean
	disabled?: boolean
	onCheckedChange: (checked: boolean) => void
}

interface SettingsSectionCardCollapsibleBodyProps {
	open: boolean
	children: ReactNode
}

const SettingsSectionCardRoot = ({ className, children }: SettingsSectionCardRootProps) => {
	return (
		<section
			className={cn(
				"@container flex flex-col rounded-2xl border border-border bg-card p-4 @md:p-5",
				className,
			)}
		>
			{children}
		</section>
	)
}

const SettingsSectionCardHeader = ({ className, children }: SettingsSectionCardSlotProps) => {
	return (
		<div
			className={cn(
				"flex flex-col gap-3 @3xl:flex-row @3xl:items-start @3xl:justify-between",
				className,
			)}
		>
			{children}
		</div>
	)
}

const SettingsSectionCardHeading = ({
	icon: Icon,
	title,
	description,
}: SettingsSectionCardHeadingProps) => {
	return (
		<div className="min-w-0 flex-1">
			<div className="flex min-w-0 items-center gap-2.5">
				<div className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-primary">
					<Icon className="size-4" />
				</div>
				<h2 className="min-w-0 text-sm font-semibold text-foreground">{title}</h2>
			</div>
			{description ? (
				<p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
			) : null}
		</div>
	)
}

const SettingsSectionCardOverrideToggle = ({
	label,
	checked,
	disabled = false,
	onCheckedChange,
}: SettingsSectionCardOverrideToggleProps) => {
	return (
		<label className="flex max-w-full min-w-0 cursor-pointer items-center justify-between gap-2.5 text-xs font-medium text-foreground @3xl:shrink-0 @3xl:justify-end">
			<span className="min-w-0 @3xl:whitespace-nowrap">{label}</span>
			<Switch
				checked={checked}
				disabled={disabled}
				onCheckedChange={(nextChecked) => {
					onCheckedChange(nextChecked)
				}}
			/>
		</label>
	)
}

const SettingsSectionCardBody = ({ className, children }: SettingsSectionCardSlotProps) => {
	return <div className={cn("pt-3", className)}>{children}</div>
}

const SettingsSectionCardRow = ({
	title,
	description,
	layout = "inline",
	children,
	footer,
}: SettingsSectionCardRowProps) => {
	if (layout === "stack") {
		return (
			<div className="min-w-0 rounded-xl border border-border bg-foreground/3 px-3 py-2.5">
				<div className="flex min-w-0 flex-col gap-2.5 @md:flex-row @md:items-center @md:justify-between">
					<div className="min-w-0 flex-1">
						<p className="text-xs font-medium text-foreground">{title}</p>
						{description ? (
							<p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
						) : null}
					</div>
					<div className="min-w-0 shrink-0">{children}</div>
				</div>
				{footer}
			</div>
		)
	}

	return (
		<div className="min-w-0 rounded-xl border border-border bg-foreground/3 px-3 py-2.5">
			<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
				<p className="min-w-0 text-xs font-medium text-foreground">{title}</p>
				<div className="shrink-0 @md:row-span-2">{children}</div>
				{description ? (
					<p className="col-span-2 text-xs leading-relaxed text-muted-foreground @md:col-span-1">
						{description}
					</p>
				) : null}
			</div>
			{footer}
		</div>
	)
}

const SettingsSectionCardCollapsibleBody = ({
	open,
	children,
}: SettingsSectionCardCollapsibleBodyProps) => {
	return (
		<AnimatedCollapse show={open} innerClassName="pt-4">
			<div className="border-t border-border/60 pt-4">{children}</div>
		</AnimatedCollapse>
	)
}

const SettingsSectionCard = Object.assign(SettingsSectionCardRoot, {
	Header: SettingsSectionCardHeader,
	Heading: SettingsSectionCardHeading,
	OverrideToggle: SettingsSectionCardOverrideToggle,
	Body: SettingsSectionCardBody,
	Row: SettingsSectionCardRow,
	CollapsibleBody: SettingsSectionCardCollapsibleBody,
})

export default SettingsSectionCard
