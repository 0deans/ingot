import type { ReactNode } from "react"

interface DetailHeaderProps {
	children: ReactNode
}

const DetailHeader = ({ children }: DetailHeaderProps) => {
	return (
		<header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3.5 @sm:flex-nowrap @md:p-4 @xl:p-5">
			{children}
		</header>
	)
}

export default DetailHeader
