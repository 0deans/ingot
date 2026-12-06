import { Compass, Flame, Globe, Package, Rocket, Warehouse, Wrench } from "lucide-react"

interface SourceIconProps {
	source: string
}

const SourceIcon = ({ source }: SourceIconProps) => {
	const iconClass = "size-4 shrink-0 text-muted-foreground"
	switch (source) {
		case "modrinth":
			return <Compass aria-hidden="true" className={iconClass} />
		case "hangar":
			return <Warehouse aria-hidden="true" className={iconClass} />
		case "curseforge":
			return <Flame aria-hidden="true" className={iconClass} />
		case "technic":
			return <Wrench aria-hidden="true" className={iconClass} />
		case "atlauncher":
			return <Rocket aria-hidden="true" className={iconClass} />
		case "ftb":
			return <Package aria-hidden="true" className={iconClass} />
		default:
			return <Globe aria-hidden="true" className={iconClass} />
	}
}

export default SourceIcon
