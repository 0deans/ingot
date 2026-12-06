import type { ServerCoreType } from "@/bindings"
import LoaderIcon from "@/features/play/components/LoaderIcon"

interface ServerIconProps {
	core: ServerCoreType
	src?: string | null
	fallbackSize: number
}

const ServerIcon = ({ core, src, fallbackSize }: ServerIconProps) => {
	if (!src) {
		return <LoaderIcon loader={core} size={fallbackSize} alt="" />
	}

	return <img src={src} alt="" className="size-full object-contain [image-rendering:pixelated]" />
}

export default ServerIcon
