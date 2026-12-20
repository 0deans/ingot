import { useTranslation } from "react-i18next"
import DetailHeader from "@/shared/components/DetailHeader"

interface ModpacksLoadingProps {
	variant: "catalog" | "detail"
}

const PLACEHOLDERS = ["one", "two", "three", "four", "five", "six"]

const ModpacksLoading = ({ variant }: ModpacksLoadingProps) => {
	const { t } = useTranslation()

	if (variant === "detail") {
		return (
			<div
				role="status"
				aria-label={t("common.loading", { defaultValue: "Loading…" })}
				className="flex animate-pulse flex-col gap-4 motion-reduce:animate-none"
			>
				<DetailHeader>
					<div className="flex min-w-0 flex-1 items-center gap-3">
						<div className="size-9 shrink-0 rounded-xl bg-foreground/8 md:size-8" />
						<div className="size-11 shrink-0 rounded-xl bg-foreground/8 md:size-10" />
						<div className="flex min-w-0 flex-1 flex-col gap-2">
							<div className="h-4 w-44 max-w-full rounded bg-foreground/8" />
							<div className="h-3 w-32 max-w-full rounded bg-foreground/6" />
						</div>
					</div>
					<div className="flex w-full justify-end @sm:w-auto">
						<div className="h-8 w-20 rounded-lg bg-foreground/8" />
					</div>
				</DetailHeader>
				<div className="h-9 w-64 max-w-full rounded-xl bg-foreground/8" />
				<div className="flex flex-col gap-4">
					<div className="h-4 w-3/4 rounded bg-foreground/8" />
					<div className="h-4 w-36 rounded bg-foreground/6" />
					<div className="h-3 w-1/2 rounded bg-foreground/6" />
					<div className="flex flex-col gap-3 rounded-2xl border border-border bg-card/65 p-5">
						<div className="h-4 w-1/3 rounded bg-foreground/8" />
						<div className="h-3 w-full rounded bg-foreground/6" />
						<div className="h-3 w-5/6 rounded bg-foreground/6" />
					</div>
				</div>
			</div>
		)
	}

	return (
		<div
			role="status"
			aria-label={t("common.loading", { defaultValue: "Loading…" })}
			className="flex animate-pulse flex-col gap-4 motion-reduce:animate-none"
		>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3">
				{PLACEHOLDERS.map((key) => {
					return (
						<div
							key={key}
							className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4"
						>
							<div className="flex items-center gap-3">
								<div className="size-12 rounded-xl bg-foreground/8" />
								<div className="flex flex-1 flex-col gap-2">
									<div className="h-4 w-3/4 rounded bg-foreground/8" />
									<div className="h-3 w-1/2 rounded bg-foreground/6" />
								</div>
							</div>
							<div className="h-3 w-full rounded bg-foreground/6" />
							<div className="h-3 w-3/4 rounded bg-foreground/6" />
							<div className="h-5 w-2/3 rounded-md bg-foreground/6" />
							<div className="flex items-center justify-between gap-2 border-t border-border pt-3">
								<div className="h-3 w-24 rounded bg-foreground/6" />
								<div className="h-7 w-16 rounded-lg bg-foreground/8" />
							</div>
						</div>
					)
				})}
			</div>
			<div className="mx-auto h-8 w-44 rounded-lg bg-foreground/6" />
		</div>
	)
}

export default ModpacksLoading
