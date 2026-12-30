import type { CSSProperties } from "react"

interface ServerMotdProps {
	motd: string
	compact?: boolean
}

const motdColors: Readonly<Record<string, string>> = {
	0: "#000000",
	1: "#0000aa",
	2: "#00aa00",
	3: "#00aaaa",
	4: "#aa0000",
	5: "#aa00aa",
	6: "#ffaa00",
	7: "#aaaaaa",
	8: "#555555",
	9: "#5555ff",
	a: "#55ff55",
	b: "#55ffff",
	c: "#ff5555",
	d: "#ff55ff",
	e: "#ffff55",
	f: "#ffffff",
}

const formatMotd = (motd: string) => {
	let style: CSSProperties = {}
	const formatted: { text: string; style: CSSProperties; offset: number }[] = []
	let offset = 0
	const segments = motd
		.replaceAll("\\n", "\n")
		.split("\n")
		.slice(0, 2)
		.join("\n")
		.split(/(§[0-9a-fk-or])/gi)
	for (const segment of segments) {
		if (/^§[0-9a-fk-or]$/i.test(segment)) {
			const code = segment.slice(1).toLowerCase()
			const color = motdColors[code]
			if (code === "r" || color) {
				style = { color }
			} else if (code === "l") {
				style = { ...style, fontWeight: 700 }
			} else if (code === "o") {
				style = { ...style, fontStyle: "italic" }
			} else if (code === "n" || code === "m") {
				const decoration = code === "n" ? "underline" : "line-through"
				style = {
					...style,
					textDecorationLine: style.textDecorationLine
						? `${style.textDecorationLine} ${decoration}`
						: decoration,
				}
			}
		} else if (segment.length > 0) {
			formatted.push({ text: segment, style, offset })
		}
		offset += segment.length
	}

	return formatted
}

const ServerMotd = ({ motd, compact = false }: ServerMotdProps) => {
	const formatted = formatMotd(motd)
	if (compact) {
		const text = formatted
			.map((segment) => {
				return segment.text
			})
			.join("")

		return (
			<p className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">
				{text.replace(/\s+/g, " ").trim()}
			</p>
		)
	}

	return (
		<p className="line-clamp-2 font-mono text-xs leading-snug wrap-anywhere whitespace-pre-line text-muted-foreground">
			{formatted.map(({ text, style, offset }) => {
				return (
					<span key={offset} style={style}>
						{text}
					</span>
				)
			})}
		</p>
	)
}

export default ServerMotd
