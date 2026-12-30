import { ChevronDown } from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { AndroidRenderer } from "@/bindings"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { isAndroidApp } from "@/shared/lib/platform"
import { cn } from "@/shared/lib/utils"
import { Input } from "@/shared/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select"

const ANDROID_RENDERER_LABEL_KEYS: Record<
	AndroidRenderer,
	| "instanceSettings.memory.androidRenderers.opengles3_ltw"
	| "instanceSettings.memory.androidRenderers.opengles2"
> = {
	opengles3_ltw: "instanceSettings.memory.androidRenderers.opengles3_ltw",
	opengles2: "instanceSettings.memory.androidRenderers.opengles2",
}

const ANDROID_RENDERERS: readonly AndroidRenderer[] = ["opengles3_ltw", "opengles2"]

interface AdvancedJavaSectionProps {
	javaPath: string
	jvmArgsText: string
	androidRenderer: AndroidRenderer
	disabled: boolean
	onJavaPathChange: (value: string) => void
	onJvmArgsTextChange: (value: string) => void
	onAndroidRendererChange: (value: AndroidRenderer) => void
}

const AdvancedJavaSection = ({
	javaPath,
	jvmArgsText,
	androidRenderer,
	disabled,
	onJavaPathChange,
	onJvmArgsTextChange,
	onAndroidRendererChange,
}: AdvancedJavaSectionProps) => {
	const { t } = useTranslation()
	const isAndroid = isAndroidApp()

	const [isOpen, setIsOpen] = useState(false)

	const selectedRendererLabel = t(ANDROID_RENDERER_LABEL_KEYS[androidRenderer])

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
				<span className="min-w-0">{t("instanceSettings.memory.advancedJava")}</span>
				<ChevronDown
					className={cn(
						"size-4 shrink-0 transition-transform duration-200",
						isOpen && "rotate-180",
					)}
				/>
			</button>

			<AnimatedCollapse show={isOpen} innerClassName="pt-3">
				<div className="grid grid-cols-1 gap-4 @xl:grid-cols-2">
					{isAndroid ? (
						<div className="flex flex-col gap-1.5">
							<label
								htmlFor="instance-android-renderer"
								className="text-xs font-medium text-foreground"
							>
								{t("instanceSettings.memory.androidRenderer")}
							</label>
							<Select
								value={androidRenderer}
								disabled={disabled}
								onValueChange={(value) => {
									if (value === "opengles3_ltw" || value === "opengles2") {
										onAndroidRendererChange(value)
									}
								}}
							>
								<SelectTrigger
									id="instance-android-renderer"
									className="h-9 w-full min-w-0 rounded-xl text-xs"
								>
									<SelectValue className="min-w-0 flex-1 truncate text-left">
										{selectedRendererLabel}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									{ANDROID_RENDERERS.map((renderer) => {
										return (
											<SelectItem key={renderer} value={renderer}>
												{t(ANDROID_RENDERER_LABEL_KEYS[renderer])}
											</SelectItem>
										)
									})}
								</SelectContent>
							</Select>
						</div>
					) : (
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
					)}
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
