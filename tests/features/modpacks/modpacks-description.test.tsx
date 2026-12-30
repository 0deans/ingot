import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import ProjectDescription from "@/features/modpacks/components/ProjectDescription"

describe("project descriptions", () => {
	it("renders Markdown after an HTML opening in Modrinth descriptions", () => {
		render(
			<ProjectDescription
				source="modrinth"
				body={"<div>Banner</div>\n\n## Features\n\n- Custom textures"}
			/>,
		)
		expect(screen.getByRole("heading", { name: "Features" })).toBeTruthy()
		expect(screen.getByText("Custom textures")).toBeTruthy()
	})

	it("renders Markdown and removes unsafe embedded HTML", () => {
		const { container } = render(
			<ProjectDescription
				source="modrinth"
				body={"# Example\n\n[Website](https://example.com)\n\n<script>alert(1)</script>"}
			/>,
		)
		expect(screen.getByRole("heading", { name: "Example" })).toBeTruthy()
		expect(screen.getByRole("link", { name: "Website" }).getAttribute("rel")).toBe(
			"noopener noreferrer",
		)
		expect(container.querySelector("script")).toBeNull()
	})

	it("sanitizes provider HTML", () => {
		const { container } = render(
			<ProjectDescription
				source="curseforge"
				body={'<p>Content</p><img src="x" onerror="alert(1)">'}
			/>,
		)
		expect(screen.getByText("Content")).toBeTruthy()
		expect(container.querySelector("img")?.hasAttribute("onerror")).toBe(false)
	})
})
