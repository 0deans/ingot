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

const SurfacesLabSection = () => {
	const { t } = useTranslation()

	const [expanded, setExpanded] = useState(false)

	return (
		<section className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card/65 p-4">
			<h2 className="text-[13.5px] font-semibold text-foreground">
				{t("uiLab.surfacesHeading", { defaultValue: "Menus, overlays and motion" })}
			</h2>
			<div className="flex flex-wrap gap-2">
				<DropdownMenu>
					<DropdownMenuTrigger render={<Button variant="outline" />}>
						Dropdown menu
					</DropdownMenuTrigger>
					<DropdownMenuContent>
						<DropdownMenuLabel>Actions</DropdownMenuLabel>
						<DropdownMenuItem>Open</DropdownMenuItem>
						<DropdownMenuItem disabled>Unavailable</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem>Remove</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<Popover>
					<PopoverTrigger render={<Button variant="outline" />}>Popover</PopoverTrigger>
					<PopoverContent>
						<p className="text-sm font-medium">Popover content</p>
						<p className="mt-1 text-xs text-muted-foreground">A small anchored surface.</p>
					</PopoverContent>
				</Popover>
				<Dialog>
					<DialogTrigger render={<Button variant="outline" />}>Dialog</DialogTrigger>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>Dialog example</DialogTitle>
							<DialogDescription>A dialog with a title, description and action.</DialogDescription>
						</DialogHeader>
						<Button>Continue</Button>
					</DialogContent>
				</Dialog>
				<Drawer>
					<DrawerTrigger render={<Button variant="outline" />}>Drawer</DrawerTrigger>
					<DrawerContent>
						<DrawerHeader>
							<DrawerTitle>Drawer example</DrawerTitle>
							<DrawerDescription>A responsive bottom surface.</DrawerDescription>
						</DrawerHeader>
						<div className="p-4">
							<Button>Continue</Button>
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
					Toggle animation
				</Button>
			</div>
			<AnimatedCollapse show={expanded}>
				<p className="rounded-lg bg-foreground/5 p-3 text-xs text-muted-foreground">
					Animated content
				</p>
			</AnimatedCollapse>
			<div className="grid min-w-0 grid-cols-1 gap-3 @2xl:grid-cols-2">
				<div className="min-w-0">
					<p className="mb-1.5 text-xs text-muted-foreground">Command</p>
					<Command className="rounded-xl border border-border">
						<CommandInput placeholder="Search commands" />
						<CommandList>
							<CommandEmpty>No results</CommandEmpty>
							<CommandGroup heading="Examples">
								<CommandItem>Open</CommandItem>
								<CommandItem>Settings</CommandItem>
							</CommandGroup>
						</CommandList>
					</Command>
				</div>
				<div className="min-w-0">
					<p className="mb-1.5 text-xs text-muted-foreground">Scroll area</p>
					<ScrollArea className="h-32 rounded-xl border border-border">
						<div className="space-y-2 p-3 text-xs">
							{["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"].map((item) => {
								return <p key={item}>{item}</p>
							})}
						</div>
					</ScrollArea>
				</div>
			</div>
		</section>
	)
}

export default SurfacesLabSection
