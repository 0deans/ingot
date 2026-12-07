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
				"flex flex-col gap-3 @xl:flex-row @xl:items-center @xl:justify-between",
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
		<div className="flex min-w-0 items-start gap-2.5">
			<div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-border bg-foreground/5 text-primary">
				<Icon className="size-4" />
			</div>
			<div className="min-w-0">
				<h2 className="text-sm font-semibold text-foreground">{title}</h2>
				{description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
			</div>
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
		<label className="flex shrink-0 cursor-pointer items-center justify-between gap-2.5 text-xs font-medium text-foreground @xl:justify-end">
			<span>{label}</span>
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
	children,
	footer,
}: SettingsSectionCardRowProps) => {
	return (
		<div className="min-w-0 rounded-xl border border-border bg-foreground/3 px-3 py-2.5">
			<div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
				<div className="min-w-0 flex-1">
					<p className="text-xs font-medium text-foreground">{title}</p>
					{description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
				</div>
				{children}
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
