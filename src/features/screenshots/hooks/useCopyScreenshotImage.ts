import { useMutation } from "@tanstack/react-query"
import { convertFileSrc } from "@tauri-apps/api/core"
import { useTranslation } from "react-i18next"
import { getApiErrorMessage } from "@/shared/api/apiError"
import { toast } from "@/shared/ui/sonner"

const PNG_MIME_TYPE = "image/png"

const fetchImageBlob = async (filePath: string): Promise<Blob> => {
	const response = await fetch(convertFileSrc(filePath))
	if (!response.ok) {
		throw new Error(`Failed to read image (HTTP ${response.status})`)
	}
	return response.blob()
}

const convertToPngBlob = async (source: Blob): Promise<Blob> => {
	if (source.type === PNG_MIME_TYPE) {
		return source
	}

	const bitmap = await createImageBitmap(source)
	try {
		const canvas = document.createElement("canvas")
		canvas.width = bitmap.width
		canvas.height = bitmap.height
		const context = canvas.getContext("2d")
		if (!context) {
			throw new Error("Canvas 2D context is unavailable")
		}
		context.drawImage(bitmap, 0, 0)

		return await new Promise<Blob>((resolve, reject) => {
			canvas.toBlob((blob) => {
				if (blob) {
					resolve(blob)
					return
				}
				reject(new Error("Failed to encode image as PNG"))
			}, PNG_MIME_TYPE)
		})
	} finally {
		bitmap.close()
	}
}

const writeImageToClipboard = async (filePath: string): Promise<void> => {
	const source = await fetchImageBlob(filePath)
	const pngBlob = await convertToPngBlob(source)
	await navigator.clipboard.write([new ClipboardItem({ [PNG_MIME_TYPE]: pngBlob })])
}

export const useCopyScreenshotImage = () => {
	const { t } = useTranslation()

	return useMutation({
		mutationFn: writeImageToClipboard,
		onSuccess: () => {
			toast.success(t("screenshots.actions.copySuccess"))
		},
		onError: (err) => {
			toast.error(t("screenshots.actions.copyError"), {
				description: getApiErrorMessage(err, t("screenshots.actions.copyError")),
			})
		},
	})
}
