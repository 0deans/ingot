import type { ReactNode } from "react"
import { cn } from "@/shared/lib/utils"

interface DetailHeaderProps {
	children: ReactNode
	className?: string
}

const DetailHeader = ({ children, className }: DetailHeaderProps) => {
	return (
		<header
			className={cn(
				"flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3.5 @sm:flex-nowrap @md:p-4 @xl:p-5",
				className,
			)}
		>
			{children}
		</header>
	)
}

export default DetailHeader
