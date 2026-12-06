import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { type ComponentProps } from "react"
import { expect, test, vi } from "vitest"
import DesktopSidebar from "@/features/shell/components/desktop/DesktopSidebar"

interface MockLinkProps extends ComponentProps<"a"> {
	to: string
}

vi.mock("@tanstack/react-router", () => {
	return {
		Link: ({ to, ...props }: MockLinkProps) => {
			return <a href={to} {...props} />
		},
	}
})

vi.mock("@/features/accounts/useActiveAccount", () => {
	return {
		useActiveAccount: () => {
			return { activeAccount: null }
		},
	}
})

vi.mock("@/features/shell/hooks/useShellRunningProcesses", () => {
	return {
		useShellRunningProcesses: () => {
			return { runningProcesses: [] }
		},
	}
})

test.each(["sonoma", "sequoia"] as const)(
	"renders the full-width %s sidebar with labels",
	(variant) => {
		render(<DesktopSidebar variant={variant} currentPath="/modpacks" layoutKey="test" />)

		expect(screen.getByRole("complementary").style.width).toBe("224px")
		expect(screen.getByText("Modpacks")).toBeTruthy()
		expect(screen.getByText("Settings")).toBeTruthy()
	},
)

test("lets the user expand and collapse the Rail", async () => {
	const user = userEvent.setup()
	render(<DesktopSidebar variant="rail" currentPath="/modpacks" layoutKey="test" />)

	await user.click(screen.getByRole("button", { name: "Expand sidebar rail" }))
	expect(screen.getByText("Modpacks")).toBeTruthy()

	await user.click(screen.getByRole("button", { name: "Collapse sidebar rail" }))
	expect(screen.queryByText("Modpacks")).toBeNull()
	await user.click(screen.getByRole("button", { name: "Expand sidebar rail" }))
	expect(screen.getByText("Modpacks")).toBeTruthy()
})

test("moves one sidebar highlight through hovered links and returns it to the active route", async () => {
	const user = userEvent.setup()
	const { rerender } = render(
		<DesktopSidebar variant="sequoia" currentPath="/modpacks/example" layoutKey="test" />,
	)
	const navigation = screen.getByRole("navigation")
	const modpacks = screen.getByRole("link", { name: "Modpacks" })
	const servers = screen.getByRole("link", { name: "Servers" })
	const settings = screen.getByRole("link", { name: "Settings" })
	const pill = navigation.querySelector(':scope > span[aria-hidden="true"]')
	expect(pill).toBeTruthy()

	const expectHighlightedLink = (link: HTMLElement) => {
		const highlights = navigation.querySelectorAll('a[data-highlighted="true"]')
		expect(highlights).toHaveLength(1)
		expect(highlights[0]).toBe(link)
		expect(navigation.querySelector(':scope > span[aria-hidden="true"]')).toBe(pill)
	}

	expectHighlightedLink(modpacks)
	await user.hover(servers)
	expectHighlightedLink(servers)
	await user.hover(settings)
	expectHighlightedLink(settings)
	await user.unhover(settings)
	expectHighlightedLink(modpacks)

	await user.hover(servers)
	rerender(<DesktopSidebar variant="sequoia" currentPath="/settings/java" layoutKey="test" />)
	await user.unhover(servers)
	expectHighlightedLink(settings)
})
