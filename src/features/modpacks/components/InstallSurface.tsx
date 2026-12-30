import { X } from "lucide-react"
import { type ReactNode, useState } from "react"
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
	onClose: () => void
	children: ReactNode
}

const InstallSurface = ({ title, description, onClose, children }: InstallSurfaceProps) => {
	const { t } = useTranslation()
	const breakpoint = useBreakpoint()

	const [open, setOpen] = useState(true)

	const handleOpenChange = (nextOpen: boolean) => {
		if (!nextOpen) {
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
			aria-label={t("common.close")}
			onClick={() => {
				handleOpenChange(false)
			}}
			className="shrink-0 cursor-pointer rounded-lg bg-foreground/5 text-muted-foreground hover:text-foreground"
		>
			<X className="size-4" />
		</Button>
	)

	const mobile = breakpoint === "mobile"
	const Header = mobile ? DrawerHeader : DialogHeader
	const Title = mobile ? DrawerTitle : DialogTitle
	const Description = mobile ? DrawerDescription : DialogDescription
	const header = (
		<Header className="gap-1.5 border-b border-border/70 px-4 pt-2 pb-3.5 text-left group-data-[swipe-axis=y]/drawer-popup:text-left md:gap-1.5 md:px-5 md:pt-3.5 md:pb-4">
			<div className="flex min-w-0 items-center justify-between gap-2">
				<Description
					title={description}
					className="min-w-0 truncate text-xs font-medium text-muted-foreground"
				>
					{description}
				</Description>
				{closeButton}
			</div>
			<Title
				title={title}
				aria-label={t("modpacks.installTitle", { name: title })}
				className="line-clamp-2 min-w-0 text-base leading-snug font-semibold tracking-tight wrap-anywhere text-foreground"
			>
				{title}
			</Title>
		</Header>
	)

	if (mobile) {
		return (
			<Drawer
				open={open}
				onOpenChange={handleOpenChange}
				onOpenChangeComplete={handleOpenChangeComplete}
				showSwipeHandle
			>
				<DrawerContent className="mx-auto max-h-[88dvh] w-full max-w-lg rounded-t-2xl border-border bg-popover">
					{header}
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
				className="flex max-h-[calc(100dvh-5rem)] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-2xl border border-border bg-popover p-0 shadow-2xl sm:max-w-lg"
			>
				{header}
				{children}
			</DialogContent>
		</Dialog>
	)
}

export default InstallSurface
