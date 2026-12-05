import { useTranslation } from "react-i18next"

const TokensLabSection = () => {
	const { t } = useTranslation()

	return (
		<section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4">
			<h2 className="text-[13.5px] font-semibold text-foreground">
				{t("uiLab.tokensHeading", { defaultValue: "Theme and typography" })}
			</h2>
			<div className="grid grid-cols-2 gap-2 @md:grid-cols-4 @4xl:grid-cols-6">
				<div className="rounded-lg border border-border bg-background p-3 text-xs text-foreground">
					Background
				</div>
				<div className="rounded-lg border border-border bg-card p-3 text-xs text-card-foreground">
					Card
				</div>
				<div className="rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground">
					Popover
				</div>
				<div className="rounded-lg border border-border bg-primary p-3 text-xs text-primary-foreground">
					Primary
				</div>
				<div className="rounded-lg border border-border bg-secondary p-3 text-xs text-secondary-foreground">
					Secondary
				</div>
				<div className="rounded-lg border border-border bg-muted p-3 text-xs text-muted-foreground">
					Muted
				</div>
				<div className="rounded-lg border border-border bg-accent p-3 text-xs text-accent-foreground">
					Accent
				</div>
				<div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
					Destructive
				</div>
			</div>
			<div className="flex flex-col gap-1">
				<p className="text-lg font-semibold tracking-tight">Heading</p>
				<p className="text-sm text-foreground">Body text</p>
				<p className="text-xs text-muted-foreground">Supporting text</p>
			</div>
		</section>
	)
}

export default TokensLabSection
