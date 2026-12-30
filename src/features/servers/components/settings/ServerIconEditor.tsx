import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { getApiErrorMessage } from "@/shared/api/apiError"
import ColorPicker from "@/shared/components/ColorPicker"
import AnimatedCollapse from "@/shared/components/motion/AnimatedCollapse"
import { formatPixels } from "@/shared/i18n/formatters"
import { useAppLocale } from "@/shared/i18n/locale"
import { Button } from "@/shared/ui/button"
import { Slider } from "@/shared/ui/slider"
import { Switch } from "@/shared/ui/switch"

export interface ServerIconOptions {
	padding: number
	contain: boolean
	solidBackground: boolean
	color: string
}

interface ServerIconEditorProps {
	source: File | string
	savedOptions?: ServerIconOptions
	replacement?: boolean
	editable: boolean
	saving: boolean
	onClose: () => void
	onDirtyChange?: (dirty: boolean) => void
	onSave: (dataUrl: string, options: ServerIconOptions) => Promise<void>
}

const iconSize = 64
const defaultOptions: ServerIconOptions = {
	padding: 0,
	contain: false,
	solidBackground: false,
	color: "#171717",
}
export const PNG_DATA_URL = "data:image/png;base64,"

const ServerIconEditor = ({
	source,
	savedOptions = defaultOptions,
	replacement = false,
	editable,
	saving,
	onClose,
	onDirtyChange,
	onSave,
}: ServerIconEditorProps) => {
	const { t } = useTranslation()
	const locale = useAppLocale()
	const fieldId = useId()
	const contextRef = useRef<CanvasRenderingContext2D | null>(null)

	const [bitmap, setBitmap] = useState<ImageBitmap>()
	const [canvasAvailable, setCanvasAvailable] = useState<boolean>()
	const [padding, setPadding] = useState(savedOptions.padding)
	const [contain, setContain] = useState(savedOptions.contain)
	const [solidBackground, setSolidBackground] = useState(savedOptions.solidBackground)
	const [color, setColor] = useState(savedOptions.color)
	const [error, setError] = useState<string>()
	const previewReady = Boolean(bitmap && canvasAvailable)
	const dirty =
		replacement ||
		padding !== savedOptions.padding ||
		contain !== savedOptions.contain ||
		solidBackground !== savedOptions.solidBackground ||
		(solidBackground && color !== savedOptions.color)
	const previewError = canvasAvailable === false ? t("servers.settings.iconPreviewFailed") : error

	const attachCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
		if (canvas) {
			contextRef.current = canvas.getContext("2d")
			setCanvasAvailable(contextRef.current !== null)
		}
	}, [])

	useEffect(() => {
		onDirtyChange?.(dirty)
	}, [dirty, onDirtyChange])

	useEffect(() => {
		const controller = new AbortController()
		let decoded: ImageBitmap | undefined
		const decode = async () => {
			try {
				const blob =
					typeof source === "string"
						? await (await fetch(source, { signal: controller.signal })).blob()
						: source
				decoded = await createImageBitmap(blob)
				if (controller.signal.aborted) {
					decoded.close()
					return
				}
				setBitmap(decoded)
			} catch (failure: unknown) {
				if (!controller.signal.aborted) {
					setError(getApiErrorMessage(failure, t("servers.settings.iconDecodeFailed")))
				}
			}
		}
		void decode()
		return () => {
			controller.abort()
			decoded?.close()
		}
	}, [source, t])

	useLayoutEffect(() => {
		const context = contextRef.current
		if (!bitmap || !context) {
			return
		}
		context.clearRect(0, 0, iconSize, iconSize)
		if (solidBackground) {
			context.fillStyle = color
			context.fillRect(0, 0, iconSize, iconSize)
		}

		const inner = iconSize - padding * 2
		const crop = Math.min(bitmap.width, bitmap.height)
		context.imageSmoothingEnabled = (contain ? Math.max(bitmap.width, bitmap.height) : crop) > inner
		context.imageSmoothingQuality = "high"
		if (contain) {
			const ratio = inner / Math.max(bitmap.width, bitmap.height)
			const width = bitmap.width * ratio
			const height = bitmap.height * ratio
			context.drawImage(bitmap, (iconSize - width) / 2, (iconSize - height) / 2, width, height)
		} else {
			context.drawImage(
				bitmap,
				(bitmap.width - crop) / 2,
				(bitmap.height - crop) / 2,
				crop,
				crop,
				padding,
				padding,
				inner,
				inner,
			)
		}
	}, [bitmap, canvasAvailable, color, contain, padding, solidBackground])

	const save = async () => {
		if (!dirty || !editable || saving || !previewReady) {
			return
		}
		setError(undefined)
		try {
			const dataUrl = contextRef.current?.canvas.toDataURL("image/png")
			if (!dataUrl?.startsWith(PNG_DATA_URL)) {
				throw new Error(t("servers.settings.iconEncodeFailed"))
			}
			await onSave(dataUrl, { padding, contain, solidBackground, color })
		} catch (failure: unknown) {
			setError(getApiErrorMessage(failure, t("servers.settings.iconSaveFailed")))
		}
	}

	return (
		<div className="@container flex min-w-0 flex-1 flex-col gap-3">
			<div className="grid min-w-0 items-start gap-4 @sm:grid-cols-[auto_minmax(0,1fr)]">
				<div className="grid justify-items-center gap-2">
					<canvas
						ref={attachCanvas}
						width={iconSize}
						height={iconSize}
						role="img"
						aria-label={t("servers.settings.iconPreview")}
						className="size-20 rounded-lg border border-border bg-background [image-rendering:pixelated]"
					/>
					<span className="text-xs text-muted-foreground">{t("servers.settings.iconSpecs")}</span>
				</div>
				<fieldset
					disabled={saving || !editable || !previewReady}
					className="grid min-w-0 rounded-xl border border-border bg-background/50"
				>
					<div className="grid gap-1 px-3 py-2">
						<label
							htmlFor={`${fieldId}-padding`}
							className="flex justify-between gap-2 text-xs font-medium"
						>
							{t("servers.settings.iconPadding")}
							<span className="shrink-0 whitespace-nowrap tabular-nums">
								{formatPixels(padding, locale, t)}
							</span>
						</label>
						<Slider
							aria-valuetext={formatPixels(padding, locale, t)}
							id={`${fieldId}-padding`}

							min={0}
							max={24}
							value={padding}

							onValueChange={setPadding}
						/>
					</div>
					{bitmap && bitmap.width !== bitmap.height && (
						<div className="flex min-w-0 items-center justify-between gap-3 border-t border-border px-3 py-2 text-xs font-medium">
							<div>
								<label htmlFor={`${fieldId}-fit`}>{t("servers.settings.iconFit")}</label>
								<p id={`${fieldId}-fit-help`} className="font-normal text-muted-foreground">
									{t("servers.settings.iconFitHelp")}
								</p>
							</div>
							<Switch
								id={`${fieldId}-fit`}
								aria-describedby={`${fieldId}-fit-help`}
								checked={contain}
								onCheckedChange={setContain}
							/>
						</div>
					)}
					<div className="flex min-w-0 items-center justify-between gap-3 border-t border-border px-3 py-2 text-xs font-medium">
						<label htmlFor={`${fieldId}-background`}>
							{t("servers.settings.iconSolidBackground")}
						</label>
						<Switch
							id={`${fieldId}-background`}
							checked={solidBackground}
							onCheckedChange={setSolidBackground}
						/>
					</div>
					<AnimatedCollapse
						show={solidBackground}
						innerClassName="border-t border-border px-3 py-2"
					>
						<ColorPicker
							label={t("servers.settings.iconBackgroundColor")}
							value={color}
							onChange={setColor}
						/>
					</AnimatedCollapse>
				</fieldset>
			</div>
			{!previewReady && !previewError && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("common.loading")}
				</p>
			)}
			{previewError && (
				<p role="alert" className="text-xs text-destructive">
					{previewError}
				</p>
			)}
			<AnimatedCollapse show={dirty} className="mt-auto">
				<div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
					<Button type="button" variant="outline" disabled={saving} onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button
						type="button"
						disabled={!editable || saving || !previewReady}
						onClick={() => {
							void save()
						}}
					>
						{saving ? t("common.saving") : t("common.saveChanges")}
					</Button>
				</div>
			</AnimatedCollapse>
		</div>
	)
}

export default ServerIconEditor
