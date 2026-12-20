import { ChevronDown } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Input } from "@/shared/ui/input"

interface AdvancedJavaSectionProps {
	javaPath: string
	jvmArgsText: string
	disabled: boolean
	onJavaPathChange: (value: string) => void
	onJvmArgsTextChange: (value: string) => void
}

const AdvancedJavaSection = ({
	javaPath,
	jvmArgsText,
	disabled,
	onJavaPathChange,
	onJvmArgsTextChange,
}: AdvancedJavaSectionProps) => {
	const { t } = useTranslation()
	const isAndroid = isAndroidApp()

	const [isOpen, setIsOpen] = useState(false)

	return (
		<div className="mt-4 border-t border-border/60 pt-3">
			<button
				type="button"
				onClick={() => {
					setIsOpen((prev) => {
						return !prev
					})
				}}
				className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-1 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
			>
				<span>{t("instanceSettings.memory.advancedJava")}</span>
				<ChevronDown
					className={cn("size-4 transition-transform duration-200", isOpen && "rotate-180")}
				/>
			</button>

			<AnimatedCollapse show={isOpen} innerClassName="pt-3">
				<div className={cn("grid grid-cols-1 gap-4", !isAndroid && "@xl:grid-cols-2")}>
					{!isAndroid ? (
						<div className="flex flex-col gap-1.5">
							<label htmlFor="instance-java-path" className="text-xs font-medium text-foreground">
								{t("instanceSettings.memory.javaPath")}
							</label>
							<Input
								id="instance-java-path"
								value={javaPath}
								disabled={disabled}
								onChange={(e) => {
									onJavaPathChange(e.target.value)
								}}
								placeholder={t("instanceSettings.memory.javaPathPlaceholder")}
							/>
						</div>
					) : null}
					<div className="flex flex-col gap-1.5">
						<label htmlFor="instance-jvm-args" className="text-xs font-medium text-foreground">
							{t("instanceSettings.memory.jvmArgs")}
						</label>
						<Input
							id="instance-jvm-args"
							value={jvmArgsText}
							disabled={disabled}
							onChange={(e) => {
								onJvmArgsTextChange(e.target.value)
							}}
							placeholder="-XX:+UseG1GC -XX:+UnlockExperimentalVMOptions"
						/>
					</div>
				</div>
			</AnimatedCollapse>
		</div>
	)
}

export default AdvancedJavaSection
