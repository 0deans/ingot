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
				className="flex flex-col gap-4"
			>
				<DetailHeader>
					<div className="flex min-w-0 flex-1 items-center gap-3">
						<div className="size-9 shrink-0 animate-pulse rounded-xl bg-foreground/8 motion-reduce:animate-none md:size-8" />
						<div className="size-11 shrink-0 animate-pulse rounded-xl bg-foreground/8 motion-reduce:animate-none md:size-10" />
						<div className="flex min-w-0 flex-1 flex-col gap-2">
							<div className="h-4 w-44 max-w-full animate-pulse rounded bg-foreground/8 motion-reduce:animate-none" />
							<div className="h-3 w-32 max-w-full animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
						</div>
					</div>
					<div className="flex w-full justify-end @sm:w-auto">
						<div className="h-8 w-20 animate-pulse rounded-lg bg-foreground/8 motion-reduce:animate-none" />
					</div>
				</DetailHeader>
				<div className="h-9 w-64 max-w-full animate-pulse rounded-xl bg-foreground/8 motion-reduce:animate-none" />
				<div className="flex flex-col gap-4">
					<div className="h-4 w-3/4 animate-pulse rounded bg-foreground/8 motion-reduce:animate-none" />
					<div className="h-4 w-36 animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
					<div className="h-3 w-1/2 animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
					<div className="flex flex-col gap-3 rounded-2xl border border-border bg-card/65 p-5">
						<div className="h-4 w-1/3 animate-pulse rounded bg-foreground/8 motion-reduce:animate-none" />
						<div className="h-3 w-full animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
						<div className="h-3 w-5/6 animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
					</div>
				</div>
			</div>
		)
	}

	return (
		<div
			role="status"
			aria-label={t("common.loading", { defaultValue: "Loading…" })}
			className="flex flex-col gap-4"
		>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3">
				{PLACEHOLDERS.map((key) => {
					return (
						<div
							key={key}
							className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card/65 p-4"
						>
							<div className="flex items-center gap-3">
								<div className="size-12 animate-pulse rounded-xl bg-foreground/8 motion-reduce:animate-none" />
								<div className="flex flex-1 flex-col gap-2">
									<div className="h-4 w-3/4 animate-pulse rounded bg-foreground/8 motion-reduce:animate-none" />
									<div className="h-3 w-1/2 animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
								</div>
							</div>
							<div className="h-3 w-full animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
							<div className="h-3 w-3/4 animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
							<div className="h-5 w-2/3 animate-pulse rounded-md bg-foreground/6 motion-reduce:animate-none" />
							<div className="flex items-center justify-between gap-2 border-t border-border pt-3">
								<div className="h-3 w-24 animate-pulse rounded bg-foreground/6 motion-reduce:animate-none" />
								<div className="h-7 w-16 animate-pulse rounded-lg bg-foreground/8 motion-reduce:animate-none" />
							</div>
						</div>
					)
				})}
			</div>
			<div className="mx-auto h-8 w-44 animate-pulse rounded-lg bg-foreground/6 motion-reduce:animate-none" />
		</div>
	)
}

export default ModpacksLoading
