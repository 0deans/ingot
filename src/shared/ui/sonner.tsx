import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast, useSonner, type ToasterProps, type ToastT } from "sonner"
import ProgressToastCard, { type ProgressToastCardProps } from "@/shared/ui/toast/ProgressToastCard"
import ToastPositionSlot, {
	ALL_POSITIONS,
	type ToastPosition,
} from "@/shared/ui/toast/ToastPositionSlot"

const resolveHotkeyMatch = (event: KeyboardEvent, hotkey: string[]): boolean => {
	if (hotkey.length === 0) {
		return false
	}
	return hotkey.every((key) => {
		if (key === "altKey") {
			return event.altKey
		}
		if (key === "ctrlKey") {
			return event.ctrlKey
		}
		if (key === "metaKey") {
			return event.metaKey
		}
		if (key === "shiftKey") {
			return event.shiftKey
		}
		return event.code === key || event.key === key
	})
}

const Toaster = ({
	id,
	position = "bottom-right",
	hotkey = ["altKey", "KeyT"],
	expand = false,
	duration = 4000,
	gap = 10,
	visibleToasts = 3,
	closeButton = false,
	toastOptions,
	className,
	customAriaLabel,
	containerAriaLabel,
}: ToasterProps) => {
	const { t } = useTranslation()
	const { toasts: rawToasts } = useSonner()

	const listRef = useRef<HTMLOListElement | null>(null)

	const [isHotkeyExpanded, setIsHotkeyExpanded] = useState(false)

	const filteredToasts = useMemo(() => {
		if (id) {
			return rawToasts.filter((item) => {
				return item.toasterId === id
			})
		}
		return rawToasts.filter((item) => {
			return !item.toasterId
		})
	}, [id, rawToasts])

	const toastsByPosition = useMemo(() => {
		const grouped: Record<ToastPosition, ToastT[]> = {
			"top-left": [],
			"top-center": [],
			"top-right": [],
			"bottom-left": [],
			"bottom-center": [],
			"bottom-right": [],
		}
		for (const item of filteredToasts) {
			const effectivePosition = item.position ?? position
			grouped[effectivePosition].push(item)
		}
		return grouped
	}, [filteredToasts, position])

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (resolveHotkeyMatch(event, hotkey)) {
				setIsHotkeyExpanded(true)
				listRef.current?.focus()
				return
			}
			if (event.code === "Escape" && listRef.current?.contains(document.activeElement)) {
				setIsHotkeyExpanded(false)
			}
		}
		document.addEventListener("keydown", handleKeyDown)
		return () => {
			document.removeEventListener("keydown", handleKeyDown)
		}
	}, [hotkey])

	const effectiveDuration = toastOptions?.duration ?? duration
	const effectiveCloseButton = toastOptions?.closeButton ?? closeButton
	const activePositions = ALL_POSITIONS.filter((slotPosition) => {
		return slotPosition === position || toastsByPosition[slotPosition].length > 0
	})
	const hotkeyLabel = hotkey.join("+").replace(/Key/g, "")
	const resolvedContainerAriaLabel = containerAriaLabel ?? t("shell.notifications.title")

	return (
		<section
			aria-label={
				customAriaLabel ??
				t("errors.sonner.hotkeyAria", {
					label: resolvedContainerAriaLabel,
					hotkey: hotkeyLabel,
				})
			}
			aria-live="polite"
			aria-relevant="additions text"
			aria-atomic="false"
			tabIndex={-1}
			className="pointer-events-none fixed inset-0 z-70 overflow-hidden"
		>
			{activePositions.map((slotPosition) => {
				const isPrimarySlot = slotPosition === position
				return (
					<ToastPositionSlot
						key={slotPosition}
						ref={isPrimarySlot ? listRef : undefined}
						position={slotPosition}
						items={toastsByPosition[slotPosition]}
						forceExpanded={expand || (isPrimarySlot && isHotkeyExpanded)}
						visibleToasts={visibleToasts}
						gap={gap}
						duration={effectiveDuration}
						closeButton={effectiveCloseButton}
						className={className}
					/>
				)
			})}
		</section>
	)
}

export { ProgressToastCard, toast, Toaster }
export type { ProgressToastCardProps }
export default Toaster
