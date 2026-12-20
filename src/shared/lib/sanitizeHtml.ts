const BLOCKED_TAGS = new Set([
	"script",
	"style",
	"iframe",
	"object",
	"embed",
	"applet",
	"form",
	"input",
	"button",
	"select",
	"textarea",
	"link",
	"meta",
	"base",
	"svg",
	"math",
	"noscript",
	"template",
])

const URL_ATTRIBUTES = new Set(["href", "src", "xlink:href", "action", "formaction", "poster"])

const stripControlAndWhitespace = (value: string): string => {
	let result = ""
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i)
		if (code <= 0x1f || code === 0x7f) {
			continue
		}
		const ch = value[i]
		if (ch.trim().length === 0) {
			continue
		}
		result += ch
	}
	return result
}

const isSafeUrl = (value: string, attrName: string): boolean => {
	const trimmed = value.trim()
	if (trimmed.length === 0) {
		return false
	}

	const normalized = stripControlAndWhitespace(trimmed.toLowerCase())
	if (normalized.startsWith("javascript:") || normalized.startsWith("vbscript:")) {
		return false
	}

	if (normalized.startsWith("data:")) {
		return attrName === "src" && normalized.startsWith("data:image/")
	}

	return true
}

const sanitizeElement = (element: Element) => {
	const tagName = element.tagName.toLowerCase()
	if (BLOCKED_TAGS.has(tagName)) {
		element.remove()
		return
	}

	const attributes = Array.from(element.attributes)
	for (const attr of attributes) {
		const attrName = attr.name.toLowerCase()
		if (attrName.startsWith("on") || attrName === "style" || attrName === "srcdoc") {
			element.removeAttribute(attr.name)
			continue
		}

		if (URL_ATTRIBUTES.has(attrName) && !isSafeUrl(attr.value, attrName)) {
			element.removeAttribute(attr.name)
		}
	}

	if (tagName === "a" && element.hasAttribute("href")) {
		element.setAttribute("target", "_blank")
		element.setAttribute("rel", "noopener noreferrer")
	}

	if (tagName === "img") {
		element.setAttribute("loading", "lazy")
		element.setAttribute("decoding", "async")
	}

	const children = Array.from(element.children)
	for (const child of children) {
		sanitizeElement(child)
	}
}

export const sanitizeHtml = (rawHtml: string): string => {
	if (rawHtml.trim().length === 0) {
		return ""
	}

	const parser = new DOMParser()
	const doc = parser.parseFromString(rawHtml, "text/html")
	const children = Array.from(doc.body.children)
	for (const child of children) {
		sanitizeElement(child)
	}

	return doc.body.innerHTML
}
