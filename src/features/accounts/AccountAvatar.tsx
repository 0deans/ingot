import { useEffect, useRef, useState } from "react"
import { getAccountInitials, type UiAccountProfile } from "@/features/accounts/accountModel"
import { useSkinDataUrl } from "@/features/skins/api/skinsApi"
import { cn } from "@/shared/lib/utils"

const SkinHead = ({ src }: { src: string }) => {
	const canvasRef = useRef<HTMLCanvasElement>(null)
	const [ready, setReady] = useState(false)

	useEffect(() => {
		const image = new Image()
		image.onload = () => {
			const context = canvasRef.current?.getContext("2d")
			const scale = image.naturalWidth / 64
			if (!context || !Number.isInteger(scale) || scale < 1) {
				return
			}
			if (image.naturalHeight !== 32 * scale && image.naturalHeight !== 64 * scale) {
				return
			}

			const size = 8 * scale
			context.clearRect(0, 0, 8, 8)
			context.imageSmoothingEnabled = false
			context.drawImage(image, size, size, size, size, 0, 0, 8, 8)
			context.drawImage(image, 40 * scale, size, size, size, 0, 0, 8, 8)
			setReady(true)
		}
		image.src = src

		return () => {
			image.onload = null
		}
	}, [src])

	return (
		<canvas
			ref={canvasRef}
			width={8}
			height={8}
			data-ready={ready}
			className={cn(
				"peer absolute inset-0 size-full [image-rendering:pixelated]",
				!ready && "invisible",
			)}
		/>
	)
}

export const AccountAvatar = ({
	account,
	className,
}: {
	account: UiAccountProfile
	className: string
}) => {
	const skinUrl = account.skinUrl ?? ""
	const inlineSkin = skinUrl.startsWith("data:image/png;base64,")
	const { data } = useSkinDataUrl(inlineSkin ? "" : skinUrl)
	const src = inlineSkin ? skinUrl : data

	return (
		<span
			aria-hidden="true"
			className={cn(
				"relative flex shrink-0 items-center justify-center overflow-hidden bg-linear-to-br font-bold text-white",
				account.avatarBg,
				className,
			)}
		>
			{src && <SkinHead key={src} src={src} />}
			<span className="peer-data-[ready=true]:invisible">
				{getAccountInitials(account.username)}
			</span>
		</span>
	)
}
