import { marked } from "marked"
import { useMemo } from "react"
import { sanitizeHtml } from "@/shared/lib/sanitizeHtml"

export const renderProjectDescriptionHtml = (body: string, source: string): string => {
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
}

interface ProjectDescriptionProps {
	body: string
	source: string
	sanitizedHtml?: string
}

const ProjectDescription = ({ body, source, sanitizedHtml }: ProjectDescriptionProps) => {
	const html = useMemo(() => {
		if (sanitizedHtml !== undefined) {
			return sanitizedHtml
		}
		return renderProjectDescriptionHtml(body, source)
	}, [body, sanitizedHtml, source])

	if (!html) {
		return null
	}

	return (
		<div
			className="news-prose min-w-0 overflow-hidden rounded-2xl border border-border bg-card/65 p-4 text-sm @lg:p-5"
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	)
}

export default ProjectDescription
