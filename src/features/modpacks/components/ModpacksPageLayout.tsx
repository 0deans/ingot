import type { ReactNode } from "react"

interface ModpacksPageLayoutProps {
	children: ReactNode
}

const ModpacksPageLayout = ({ children }: ModpacksPageLayoutProps) => {
	return (
		<div className="@container mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-4">
			{children}
		</div>
	)
}

export default ModpacksPageLayout
