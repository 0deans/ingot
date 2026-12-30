interface SliderProps {
	id?: string
	"aria-label"?: string
	"aria-valuetext"?: string
	min: number
	max: number
	step?: number
	value: number
	disabled?: boolean
	onValueChange: (value: number) => void
	onCommit?: () => void
}

const Slider = ({
	min,
	max,
	value,
	step = 1,
	disabled,
	onValueChange,
	onCommit,
	...labels
}: SliderProps) => {
	const fraction = max > min ? (value - min) / (max - min) : 0
	const progress = `${Math.min(1, Math.max(0, fraction)) * 100}%`

	return (
		<div data-slot="slider" className="group/slider relative flex h-7 w-full shrink-0 items-center">
			<input
				{...labels}
				type="range"
				min={min}
				max={max}
				step={step}
				value={value}
				disabled={disabled || max <= min}
				onChange={(event) => {
					onValueChange(event.currentTarget.valueAsNumber)
				}}
				onPointerUp={onCommit}
				onKeyUp={onCommit}
				className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed forced-colors:opacity-100"
			/>
			<div
				aria-hidden="true"
				className="pointer-events-none relative mx-2 h-1.5 grow rounded-full bg-foreground/12 peer-disabled:opacity-50 forced-colors:hidden"
			>
				<div
					className="relative h-full rounded-full bg-linear-to-r from-primary/65 to-primary"
					style={{ width: progress }}
				>
					<span className="absolute inset-e-0 top-1/2 size-4 translate-x-1/2 -translate-y-1/2 rounded-full border-4 border-primary bg-background shadow-sm ring-primary/20 outline-ring group-has-focus-visible/slider:outline-2 group-has-focus-visible/slider:outline-offset-3 group-has-[:enabled:active]/slider:scale-110 group-has-[:enabled:hover]/slider:ring-4 motion-safe:transition-[scale,box-shadow] rtl:-translate-x-1/2" />
				</div>
			</div>
		</div>
	)
}

export { Slider }
