import { render, screen } from "@testing-library/react"
import { type ReactNode } from "react"
import { expect, it, vi } from "vitest"
import type { UnifiedContentItem } from "@/bindings"
import ModpacksResults from "@/features/modpacks/components/ModpacksResults"

interface MockLinkProps {
	children: ReactNode
	to: string
}

const query = vi.hoisted(() => {
	return { isPlaceholderData: true }
})

const item: UnifiedContentItem = {
	id: "mr:project",
	source: "modrinth",
	projectType: "mod",
	slug: "project",
	title: "Project",
	description: "",
	author: "Author",
	iconUrl: null,
	downloads: 0,
	follows: null,
	categories: [],
	latestVersion: null,
	gameVersions: [],
	loaders: [],
	websiteUrl: null,
	dateModified: null,
}

vi.mock("@tanstack/react-router", () => {
	return {
		getRouteApi: () => {
			return {
				useNavigate: () => {
					return vi.fn()
				},
				useSearch: () => {
					return { category: "mod" }
				},
			}
		},
		Link: ({ children, to }: MockLinkProps) => {
			return <a href={to}>{children}</a>
		},
	}
})

vi.mock("@/features/modpacks/api/contentApi", () => {
	return {
		useContentSearch: () => {
			return {
				data: { items: [item], totalHits: 1 },
				isPending: false,
				isError: false,
				isFetching: query.isPlaceholderData,
				isPlaceholderData: query.isPlaceholderData,
			}
		},
	}
})

it("keeps placeholder cards visible but disables their actions until the search resolves", () => {
	const view = render(<ModpacksResults />)
	expect(screen.getByText("Project")).toBeTruthy()
	expect(screen.queryByRole("link", { name: "Project" })).toBeNull()
	expect(screen.getByRole("button", { name: "Install" }).hasAttribute("disabled")).toBe(true)

	query.isPlaceholderData = false
	view.rerender(<ModpacksResults />)

	expect(screen.getByRole("link", { name: "Project" })).toBeTruthy()
	expect(screen.getByRole("button", { name: "Install" }).hasAttribute("disabled")).toBe(false)
})
