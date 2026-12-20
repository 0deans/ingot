import { useMemo } from "react"
import { encode } from "uqr"
import { cn } from "@/shared/lib/utils"

interface InvitationQrCodeProps {
	value: string
	ariaLabel: string
	className?: string
}

interface QrSvgMatrix {
	size: number
	pathData: string
}

const buildQrSvgMatrix = (value: string): QrSvgMatrix | null => {
	const trimmed = value.trim()
	if (trimmed.length === 0) {
		return null
	}
	try {
		const encoded = encode(trimmed, { ecc: "M", border: 2 })
		let pathData = ""
		for (let y = 0; y < encoded.size; y += 1) {
			const row = encoded.data[y]
			if (!row) {
				continue
			}
			for (let x = 0; x < encoded.size; x += 1) {
				if (row[x]) {
					pathData += `M${x} ${y}h1v1h-1z`
				}
			}
		}
		return {
			size: encoded.size,
			pathData,
		}
	} catch {
		return null
	}
}

const InvitationQrCode = ({ value, ariaLabel, className }: InvitationQrCodeProps) => {
	const matrix = useMemo(() => {
		return buildQrSvgMatrix(value)
	}, [value])

	if (matrix === null) {
		return null
	}

	return (
		<div
			className={cn(
				"shrink-0 rounded-2xl bg-white p-2.5 shadow-sm ring-1 ring-black/10 dark:ring-white/15",
				className,
			)}
		>
			<svg
				role="img"
				aria-label={ariaLabel}
				viewBox={`0 0 ${matrix.size} ${matrix.size}`}
				shapeRendering="crispEdges"
				className="block size-36 sm:size-40"
			>
				<rect width={matrix.size} height={matrix.size} fill="#ffffff" />
				<path d={matrix.pathData} fill="#09090b" />
			</svg>
		</div>
	)
}

export default InvitationQrCode
