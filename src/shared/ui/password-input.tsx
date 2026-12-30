import { Eye, EyeOff } from "lucide-react"
import { type ComponentProps, useState } from "react"
import { useTranslation } from "react-i18next"
import { cn } from "@/shared/lib/utils"
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/shared/ui/input-group"

interface PasswordInputProps extends Omit<ComponentProps<"input">, "type"> {
	showLabel?: string
	hideLabel?: string
}

const PasswordInput = ({
	className,
	showLabel,
	hideLabel,
	disabled,
	ref,
	...props
}: PasswordInputProps) => {
	const { t } = useTranslation()

	const [isVisible, setIsVisible] = useState(false)

	const resolvedShowLabel = showLabel ?? t("errors.passwordInput.show")
	const resolvedHideLabel = hideLabel ?? t("errors.passwordInput.hide")
	const toggleLabel = isVisible ? resolvedHideLabel : resolvedShowLabel

	return (
		<InputGroup data-disabled={disabled ? "true" : undefined} className={cn(className)}>
			<InputGroupInput
				ref={ref}
				type={isVisible ? "text" : "password"}
				disabled={disabled}
				className="h-full"
				{...props}
			/>
			<InputGroupAddon align="inline-end">
				<InputGroupButton
					size="icon-xs"
					disabled={disabled}
					aria-label={toggleLabel}
					aria-pressed={isVisible}
					onMouseDown={(event) => {
						event.preventDefault()
					}}
					onClick={() => {
						setIsVisible((prev) => {
							return !prev
						})
					}}
					className="text-muted-foreground hover:text-foreground"
				>
					{isVisible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
				</InputGroupButton>
			</InputGroupAddon>
		</InputGroup>
	)
}

export { PasswordInput }
export default PasswordInput
