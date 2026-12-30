import { cn } from "@/shared/lib/utils"

interface FileNameProps {
	name: string
	className?: string
}

const FileName = ({ name, className }: FileNameProps) => {
	const suffix = name.match(/(?:[_-][\p{L}\p{N}]{1,8})?\.[\p{L}\p{N}]{1,8}$/u)?.[0] ?? ""
	const stem = name.slice(0, name.length - suffix.length)

	return (
		<span className={cn("inline-flex max-w-full min-w-0", className)}>
			<span className="truncate">{stem}</span>
			{suffix && <span className="shrink-0 whitespace-nowrap">{suffix}</span>}
		</span>
	)
}

export default FileName
