import { type LucideIcon } from "lucide-react"

interface OnboardingStepIntroProps {
	icon: LucideIcon
	title: string
	subtitle: string
}

const OnboardingStepIntro = ({ icon: Icon, title, subtitle }: OnboardingStepIntroProps) => {
	return (
		<div className="min-w-0">
			<div className="flex min-w-0 items-center gap-3">
				<div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
					<Icon className="size-4.5" />
				</div>
				<h2 className="min-w-0 text-base font-semibold text-foreground sm:text-lg">{title}</h2>
			</div>
			<p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">{subtitle}</p>
		</div>
	)
}

export default OnboardingStepIntro
