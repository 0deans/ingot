import { useState } from "react"
import { useTranslation } from "react-i18next"

interface ServerMetricChartProps {
	label: string
	values: readonly (number | null)[]
	max: number
	format: (value: number) => string
}

const historyLength = 60
const chartWidth = historyLength - 1
const chartHeight = 40

const ServerMetricChart = ({ label, values, max, format }: ServerMetricChartProps) => {
	const { t } = useTranslation()

	const [hoverSlot, setHoverSlot] = useState<number>()

	let path = ""
	let hasPrevious = false
	let latestPoint: { x: number; y: number } | undefined
	for (const [x, value] of values.entries()) {
		if (value === null) {
			hasPrevious = false
			continue
		}

		const y = chartHeight - 2 - (Math.min(Math.max(value, 0), max) / max) * (chartHeight - 4)
		path += `${hasPrevious ? "L" : "M"}${x},${y} `
		hasPrevious = true
		latestPoint = { x, y }
	}

	const hoverIndex = hoverSlot !== undefined && hoverSlot < values.length ? hoverSlot : undefined
	const active = hoverIndex === undefined ? values.at(-1) : values[hoverIndex]
	const observed = values.filter((value) => {
		return value !== null
	})
	const average =
		observed.reduce((total, value) => {
			return total + value
		}, 0) / Math.max(1, observed.length)
	const summary = [
		{
			label: t("servers.overview.chartLowLabel"),
			value: Math.min(...observed),
		},
		{ label: t("servers.overview.chartAverageLabel"), value: average },
		{
			label: t("servers.overview.chartPeakLabel"),
			value: Math.max(...observed),
		},
	]

	return (
		<figure className="grid h-full min-w-0 grid-rows-[auto_1fr_auto] gap-3 rounded-xl border border-border bg-background/60 p-3">
			<figcaption className="flex min-w-0 items-baseline justify-between gap-x-2 text-sm">
				<span title={label} className="min-w-0 truncate font-medium">
					{label}
				</span>
				<span className="shrink-0 font-semibold whitespace-nowrap tabular-nums">
					{active == null ? "—" : format(active)}
				</span>
			</figcaption>
			<div
				className="relative h-24 touch-pan-y select-none"
				onPointerMove={(event) => {
					const bounds = event.currentTarget.getBoundingClientRect()
					if (bounds.width > 0) {
						const fraction = (event.clientX - bounds.left) / bounds.width
						const position = Math.max(0, Math.min(1, fraction))
						setHoverSlot(Math.round(position * chartWidth))
					}
				}}
				onPointerLeave={() => {
					setHoverSlot(undefined)
				}}
				onPointerCancel={() => {
					setHoverSlot(undefined)
				}}
			>
				<svg
					viewBox={`0 0 ${chartWidth} ${chartHeight}`}
					preserveAspectRatio="none"
					className="size-full"
					aria-hidden="true"
				>
					<path
						d={`M0,2 H${chartWidth} M0,20 H${chartWidth} M0,38 H${chartWidth}`}
						className="stroke-border"
						strokeDasharray="2 3"
						vectorEffect="non-scaling-stroke"
					/>
					<path
						d={path}
						className="fill-none stroke-primary"
						strokeWidth="1.5"
						strokeLinejoin="round"
						vectorEffect="non-scaling-stroke"
					/>
					{latestPoint && (
						<line
							x1={latestPoint.x === 0 ? 0.2 : latestPoint.x - 0.2}
							x2={latestPoint.x}
							y1={latestPoint.y}
							y2={latestPoint.y}
							className="stroke-primary"
							strokeWidth="3"
							strokeLinecap="round"
							vectorEffect="non-scaling-stroke"
						/>
					)}
					{hoverIndex !== undefined && (
						<line
							x1={hoverIndex}
							x2={hoverIndex}
							y1={0}
							y2={chartHeight}
							className="stroke-muted-foreground"
							vectorEffect="non-scaling-stroke"
						/>
					)}
				</svg>
				{observed.length === 0 && (
					<p className="pointer-events-none absolute inset-0 grid place-items-center text-center text-xs text-muted-foreground">
						{t("servers.overview.noSamples")}
					</p>
				)}
			</div>
			<dl className="grid grid-cols-3 gap-2 border-t border-border pt-2 text-xs">
				{summary.map(({ label: statLabel, value }) => {
					const formatted = observed.length > 0 ? format(value) : "—"
					return (
						<div key={statLabel} className="min-w-0">
							<dt title={statLabel} className="truncate text-muted-foreground">
								{statLabel}
							</dt>
							<dd title={formatted} className="truncate font-medium tabular-nums">
								{formatted}
							</dd>
						</div>
					)
				})}
			</dl>
		</figure>
	)
}

export default ServerMetricChart
