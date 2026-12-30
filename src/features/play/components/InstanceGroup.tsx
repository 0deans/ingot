import { AnimatePresence, motion, type Transition } from "motion/react"
import type { ReactNode } from "react"
import InstanceCard from "@/features/play/components/InstanceCard"
import type { InstanceSection } from "@/features/play/types"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"
import { cn } from "@/shared/lib/utils"

interface InstanceGroupProps {
	section: InstanceSection
	hideHeader?: boolean
	children?: ReactNode
}

const GROUP_TRANSITION: Transition = { duration: 0.18, ease: SMOOTH_EASE }

const InstanceGroup = ({ section, hideHeader = false, children }: InstanceGroupProps) => {
	return (
		<motion.section
			initial={{ opacity: 0, y: 6 }}
			animate={{ opacity: 1, y: 0 }}
			exit={{ opacity: 0, y: -6 }}
			transition={GROUP_TRANSITION}
			className="flex flex-col gap-2"
		>
			{!hideHeader && section.title.length > 0 ? (
				<div className="flex items-center gap-2 px-0.5">
					{section.dotClass ? (
						<span className={cn("size-2 shrink-0 rounded-full", section.dotClass)} />
					) : null}
					<h3
						title={section.title}
						className="min-w-0 truncate text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
					>
						{section.title}
					</h3>
					<span className="shrink-0 rounded-full bg-foreground/6 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-muted-foreground tabular-nums">
						{section.items.length}
					</span>
				</div>
			) : null}

			<div className="grid grid-cols-1 gap-2.5 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4">
				<AnimatePresence initial={false} mode="popLayout">
					{section.items.map((inst) => {
						return <InstanceCard key={inst.id} instance={inst} />
					})}
				</AnimatePresence>
				{children}
			</div>
		</motion.section>
	)
}

export default InstanceGroup
