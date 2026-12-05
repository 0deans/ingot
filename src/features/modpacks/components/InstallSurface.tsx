import { X } from "lucide-react"
import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { useBreakpoint } from "@/features/shell/hooks/useBreakpoint"
import { Button } from "@/shared/ui/button"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/shared/ui/dialog"
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@/shared/ui/drawer"

interface InstallSurfaceProps {
	title: string
	description: string
	pending: boolean
	onClose: () => void
	children: ReactNode
}

const InstallSurface = ({
	title,
	description,
	pending,
	onClose,
	children,
}: InstallSurfaceProps) => {
	const { t } = useTranslation()
	const breakpoint = useBreakpoint()

	const [open, setOpen] = useState(true)

	const handleOpenChange = (open: boolean) => {
		if (!open && !pending) {
			setOpen(false)
		}
	}

	const handleOpenChangeComplete = (isOpen: boolean) => {
		if (!isOpen) {
			onClose()
		}
	}

	const closeButton = (
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			disabled={pending}
			aria-label={t("common.close")}
			onClick={() => {
				handleOpenChange(false)
			}}
		>
			<X className="size-4" />
		</Button>
	)

	if (breakpoint === "mobile") {
		return (
			<Drawer
				open={open}
				onOpenChange={handleOpenChange}
				onOpenChangeComplete={handleOpenChangeComplete}
				showSwipeHandle
			>
				<DrawerContent className="mx-auto max-h-[85dvh] w-full max-w-lg rounded-t-2xl border-border bg-popover backdrop-blur-xl">
					<DrawerHeader className="flex-row items-start justify-between gap-3 text-left">
						<div className="min-w-0">
							<DrawerTitle className="wrap-break-word">{title}</DrawerTitle>
							<DrawerDescription>{description}</DrawerDescription>
						</div>
						{closeButton}
					</DrawerHeader>
					{children}
				</DrawerContent>
			</Drawer>
		)
	}

	return (
		<Dialog
			open={open}
			onOpenChange={handleOpenChange}
			onOpenChangeComplete={handleOpenChangeComplete}
		>
			<DialogContent
				showCloseButton={false}
				className="flex max-h-[calc(100dvh-5rem)] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-2xl border border-border bg-popover p-0 shadow-2xl backdrop-blur-xl sm:max-w-lg"
			>
				<DialogHeader className="flex-row items-start justify-between gap-3 border-b border-border px-5 py-4 text-left">
					<div className="min-w-0">
						<DialogTitle className="wrap-break-word">{title}</DialogTitle>
						<DialogDescription>{description}</DialogDescription>
					</div>
					{closeButton}
				</DialogHeader>
				{children}
			</DialogContent>
		</Dialog>
	)
}

export default InstallSurface
