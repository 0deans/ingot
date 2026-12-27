import { useTranslation } from "react-i18next"

const TokensLabSection = () => {
	const { t } = useTranslation()

	return (
		<section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4">
			<h2 className="text-[13.5px] font-semibold text-foreground">{t("uiLab.tokensHeading")}</h2>
			<div className="grid grid-cols-2 gap-2 @md:grid-cols-4 @4xl:grid-cols-6">
				<div className="rounded-lg border border-border bg-background p-3 text-xs text-foreground">
					{t("uiLab.tokens.background")}
				</div>
				<div className="rounded-lg border border-border bg-card p-3 text-xs text-card-foreground">
					{t("uiLab.tokens.card")}
				</div>
				<div className="rounded-lg border border-border bg-popover p-3 text-xs text-popover-foreground">
					{t("uiLab.tokens.popover")}
				</div>
				<div className="rounded-lg border border-border bg-primary p-3 text-xs text-primary-foreground">
					{t("uiLab.tokens.primary")}
				</div>
				<div className="rounded-lg border border-border bg-secondary p-3 text-xs text-secondary-foreground">
					{t("uiLab.tokens.secondary")}
				</div>
				<div className="rounded-lg border border-border bg-muted p-3 text-xs text-muted-foreground">
					{t("uiLab.tokens.muted")}
				</div>
				<div className="rounded-lg border border-border bg-accent p-3 text-xs text-accent-foreground">
					{t("uiLab.tokens.accent")}
				</div>
				<div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
					{t("uiLab.tokens.destructive")}
				</div>
			</div>
			<div className="flex flex-col gap-1">
				<p className="text-lg font-semibold tracking-tight">{t("uiLab.tokens.headingSample")}</p>
				<p className="text-sm text-foreground">{t("uiLab.tokens.bodySample")}</p>
				<p className="text-xs text-muted-foreground">{t("uiLab.tokens.supportingSample")}</p>
			</div>
		</section>
	)
}

export default TokensLabSection
