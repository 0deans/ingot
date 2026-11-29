const SKELETON_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-5", "sk-6"] as const

const NewsSkeletonGrid = () => {
	return (
		<div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-4">
			{SKELETON_KEYS.map((key) => {
				return (
					<div
						key={key}
						className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card/50"
					>
						<div className="aspect-video w-full animate-pulse bg-foreground/6" />
						<div className="flex flex-col gap-2.5 p-4">
							<div className="flex items-center gap-2">
								<div className="h-5 w-16 animate-pulse rounded-md bg-foreground/8" />
								<div className="h-5 w-14 animate-pulse rounded-md bg-foreground/6" />
							</div>
							<div className="h-4 w-5/6 animate-pulse rounded bg-foreground/8" />
							<div className="h-3.5 w-full animate-pulse rounded bg-foreground/6" />
							<div className="h-3.5 w-3/4 animate-pulse rounded bg-foreground/6" />
							<div className="mt-2 h-8 w-full animate-pulse rounded-xl bg-foreground/8" />
						</div>
					</div>
				)
			})}
		</div>
	)
}

export default NewsSkeletonGrid
