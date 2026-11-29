import type { ReactNode } from "react"
import { cn } from "@/shared/lib/utils"

interface InstanceTabToolbarProps {
	children: ReactNode
	className?: string
}

const InstanceTabToolbar = ({ children, className }: InstanceTabToolbarProps) => {
	return (
		<div
			className={cn(
				"flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-2.5 @md:p-3",
				className,
			)}
		>
			{children}
		</div>
	)
}

export default InstanceTabToolbar
