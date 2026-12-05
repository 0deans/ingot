import { marked } from "marked"
import { useMemo } from "react"
import { sanitizeHtml } from "@/shared/lib/sanitizeHtml"

interface ProjectDescriptionProps {
	body: string
	source: string
}

const ProjectDescription = ({ body, source }: ProjectDescriptionProps) => {
	const html = useMemo(() => {
		const trimmed = body.trim()
		if (!trimmed) {
			return ""
		}
		const isHtml =
			source === "curseforge" ||
			source === "technic" ||
			(source !== "modrinth" && trimmed.startsWith("<"))
		const rendered = isHtml ? body : marked.parse(body, { async: false })
		return sanitizeHtml(rendered)
	}, [body, source])

	if (!html) {
		return null
	}

	return (
		<div
			className="news-prose rounded-2xl border border-border bg-card/65 p-5 text-sm"
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	)
}

export default ProjectDescription
