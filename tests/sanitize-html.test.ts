import { describe, expect, it } from "vitest"
import { sanitizeHtml } from "@/shared/lib/sanitizeHtml"

describe("sanitizeHtml", () => {
	it("strips dangerous tags and inline event handlers", () => {
		const raw =
			'<p onclick="alert(1)" style="color:red">Hello</p><script>evil()</script><iframe src="https://evil.example"></iframe>'
		const clean = sanitizeHtml(raw)
		expect(clean).toBe("<p>Hello</p>")
	})

	it("blocks javascript: and non-image data: URLs while hardening safe links and images", () => {
		const raw =
			'<a href="javascript:alert(1)">Bad</a><a href="https://minecraft.net/article/test">Good</a><img src="https://minecraft.net/pic.png" alt="pic">'
		const clean = sanitizeHtml(raw)
		expect(clean).toContain("<a>Bad</a>")
		expect(clean).toContain('href="https://minecraft.net/article/test"')
		expect(clean).toContain('target="_blank"')
		expect(clean).toContain('rel="noopener noreferrer"')
		expect(clean).toContain('loading="lazy"')
	})
})
