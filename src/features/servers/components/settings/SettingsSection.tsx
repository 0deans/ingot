import type { ReactNode } from "react"

interface SettingsSectionProps {
	title: string
	description?: string
	action?: ReactNode
	children: ReactNode
}

const SettingsSection = ({ title, description, action, children }: SettingsSectionProps) => {
	return (
		<section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4 @lg:p-5">
			<header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
				<div className="grid min-w-0 gap-1">
					<h3 className="text-sm font-semibold">{title}</h3>
					{description && <p className="text-xs text-muted-foreground">{description}</p>}
				</div>
				{action}
			</header>
			{children}
		</section>
	)
}

export default SettingsSection
