import { useState } from "react"
import { useTranslation } from "react-i18next"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { Button } from "@/shared/ui/button"
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/shared/ui/command"
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/shared/ui/dialog"
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from "@/shared/ui/drawer"
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover"
import { ScrollArea } from "@/shared/ui/scroll-area"

const SCROLL_ITEM_KEYS = [
	"uiLab.surfaces.scrollItems.one",
	"uiLab.surfaces.scrollItems.two",
	"uiLab.surfaces.scrollItems.three",
	"uiLab.surfaces.scrollItems.four",
	"uiLab.surfaces.scrollItems.five",
	"uiLab.surfaces.scrollItems.six",
	"uiLab.surfaces.scrollItems.seven",
	"uiLab.surfaces.scrollItems.eight",
] as const

const SurfacesLabSection = () => {
	const { t } = useTranslation()

	const [expanded, setExpanded] = useState(false)

	return (
		<section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4">
			<h2 className="text-[13.5px] font-semibold text-foreground">{t("uiLab.surfacesHeading")}</h2>
			<div className="flex flex-wrap gap-2">
				<DropdownMenu>
					<DropdownMenuTrigger render={<Button variant="outline" />}>
						{t("uiLab.surfaces.dropdownLabel")}
					</DropdownMenuTrigger>
					<DropdownMenuContent>
						<DropdownMenuLabel>{t("uiLab.surfaces.actionsButton")}</DropdownMenuLabel>
						<DropdownMenuItem>{t("uiLab.surfaces.openItem")}</DropdownMenuItem>
						<DropdownMenuItem disabled>{t("uiLab.surfaces.unavailableItem")}</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem>{t("uiLab.surfaces.removeItem")}</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<Popover>
					<PopoverTrigger render={<Button variant="outline" />}>
						{t("uiLab.surfaces.popoverLabel")}
					</PopoverTrigger>
					<PopoverContent>
						<p className="text-sm font-medium">{t("uiLab.surfaces.popoverTitle")}</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{t("uiLab.surfaces.popoverDescription")}
						</p>
					</PopoverContent>
				</Popover>
				<Dialog>
					<DialogTrigger render={<Button variant="outline" />}>
						{t("uiLab.surfaces.dialogLabel")}
					</DialogTrigger>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>{t("uiLab.surfaces.dialogTitle")}</DialogTitle>
							<DialogDescription>{t("uiLab.surfaces.dialogDescription")}</DialogDescription>
						</DialogHeader>
						<Button>{t("uiLab.surfaces.continueButton")}</Button>
					</DialogContent>
				</Dialog>
				<Drawer>
					<DrawerTrigger render={<Button variant="outline" />}>
						{t("uiLab.surfaces.drawerLabel")}
					</DrawerTrigger>
					<DrawerContent>
						<DrawerHeader>
							<DrawerTitle>{t("uiLab.surfaces.drawerTitle")}</DrawerTitle>
							<DrawerDescription>{t("uiLab.surfaces.drawerDescription")}</DrawerDescription>
						</DrawerHeader>
						<div className="p-4">
							<Button>{t("uiLab.surfaces.continueButton")}</Button>
						</div>
					</DrawerContent>
				</Drawer>
				<Button
					variant="outline"
					onClick={() => {
						setExpanded((previous) => {
							return !previous
						})
					}}
				>
					{t("uiLab.surfaces.toggleAnimation")}
				</Button>
			</div>
			<AnimatedCollapse show={expanded}>
				<p className="rounded-lg bg-foreground/5 p-3 text-xs text-muted-foreground">
					{t("uiLab.surfaces.animatedContent")}
				</p>
			</AnimatedCollapse>
			<div className="grid min-w-0 grid-cols-1 gap-3 @2xl:grid-cols-2">
				<div className="min-w-0">
					<p className="mb-1.5 text-xs text-muted-foreground">{t("uiLab.surfaces.commandLabel")}</p>
					<Command className="rounded-xl border border-border">
						<CommandInput placeholder={t("uiLab.surfaces.commandPlaceholder")} />
						<CommandList>
							<CommandEmpty>{t("uiLab.surfaces.commandEmpty")}</CommandEmpty>
							<CommandGroup heading={t("uiLab.surfaces.commandGroup")}>
								<CommandItem>{t("uiLab.surfaces.openItem")}</CommandItem>
								<CommandItem>{t("uiLab.surfaces.commandSettings")}</CommandItem>
							</CommandGroup>
						</CommandList>
					</Command>
				</div>
				<div className="min-w-0">
					<p className="mb-1.5 text-xs text-muted-foreground">
						{t("uiLab.surfaces.scrollAreaLabel")}
					</p>
					<ScrollArea className="h-32 rounded-xl border border-border">
						<div className="space-y-2 p-3 text-xs">
							{SCROLL_ITEM_KEYS.map((key) => {
								return <p key={key}>{t(key)}</p>
							})}
						</div>
					</ScrollArea>
				</div>
			</div>
		</section>
	)
}

export default SurfacesLabSection
