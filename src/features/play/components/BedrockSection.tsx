import { motion, type Transition } from "motion/react"
import { useTranslation } from "react-i18next"
import BedrockCard from "@/features/play/components/BedrockCard"
import { SMOOTH_EASE } from "@/shared/components/motion/motionTokens"

interface BedrockSectionProps {
	isSelected: boolean
	onSelect: (id: string) => void
}

const SECTION_TRANSITION: Transition = { duration: 0.18, ease: SMOOTH_EASE }

const BedrockSection = ({ isSelected, onSelect }: BedrockSectionProps) => {
	const { t } = useTranslation()
	const heading = t("play.groups.bedrock")

	return (
		<motion.section
			key="bedrock-section"
			layout="position"
			initial={{ opacity: 0, y: 6 }}
			animate={{ opacity: 1, y: 0 }}
			exit={{ opacity: 0, y: -6 }}
			transition={SECTION_TRANSITION}
			className="flex flex-col gap-2"
		>
			<div className="flex items-center gap-2 px-0.5">
				<span className="size-2 shrink-0 rounded-full bg-cyan-400" />
				<h3
					title={heading}
					className="min-w-0 truncate text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
				>
					{heading}
				</h3>
				<span className="shrink-0 rounded-full bg-foreground/6 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-muted-foreground tabular-nums">
					1
				</span>
			</div>

			<div className="grid grid-cols-1 gap-2.5 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4">
				<BedrockCard isSelected={isSelected} onSelect={onSelect} />
			</div>
		</motion.section>
	)
}

export default BedrockSection
