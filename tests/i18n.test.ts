import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
	AVAILABLE_TRANSLATION_LOCALES,
	i18n,
	resolveTranslationLocale,
	syncI18nLanguage,
} from "@/shared/i18n/i18n"

const flattenLocaleEntries = (
	obj: Record<string, unknown>,
	prefix = "",
	out: Record<string, string> = {},
): Record<string, string> => {
	for (const [key, value] of Object.entries(obj)) {
		const fullKey = prefix ? `${prefix}.${key}` : key
		if (value !== null && typeof value === "object" && !Array.isArray(value)) {
			const nested = Object.fromEntries(Object.entries(value))
			flattenLocaleEntries(nested, fullKey, out)
		} else {
			out[fullKey] = String(value)
		}
	}
	return out
}

const collectSourceFiles = (dir: string, acc: string[] = []): string[] => {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name)
		if (entry.isDirectory()) {
			collectSourceFiles(fullPath, acc)
		} else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
			acc.push(fullPath)
		}
	}
	return acc
}

const extractBalancedCallArgs = (source: string, openParenIdx: number): string => {
	let depth = 0
	let inQuote: string | null = null
	for (let i = openParenIdx; i < source.length; i += 1) {
		const ch = source[i]
		if (inQuote) {
			if (ch === "\\") {
				i += 1
				continue
			}
			if (ch === inQuote) {
				inQuote = null
			}
			continue
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			inQuote = ch
			continue
		}
		if (ch === "(") {
			depth += 1
		} else if (ch === ")") {
			depth -= 1
			if (depth === 0) {
				return source.slice(openParenIdx + 1, i)
			}
		}
	}
	return ""
}

const extractPlaceholderVars = (text: string): string[] => {
	const vars = new Set<string>()
	for (const match of text.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) {
		if (match[1]) {
			vars.add(match[1])
		}
	}
	return Array.from(vars)
}

afterEach(async () => {
	await syncI18nLanguage("en")
})

describe("i18n runtime & fallback configuration", () => {
	it("loads English translations from public/locales/en.json", () => {
		expect(AVAILABLE_TRANSLATION_LOCALES).toContain("en")
		expect(i18n.t("settings.language.title")).toBe("Display Language")
		expect(i18n.t("settings.java.title", { ramGb: 8 })).toBe("Default Memory Allocation (8 GB)")
	})

	it("provides English keys across shell, play, and feature namespaces", () => {
		expect(i18n.t("nav.items.play.label")).toBe("Play")
		expect(i18n.t("shell.statusActive", { count: 2 })).toBe("2 Active")
		expect(i18n.t("shell.notifications.unreadAria", { count: 3 })).toBe("Notifications (3 unread)")
		expect(i18n.t("errors.notFound.badge")).toBe("404 • ROUTE NOT FOUND")
		expect(i18n.t("play.allInstancesHeading")).toBe("All Instances")
		expect(i18n.t("instanceDetail.jvm.title", { ram: 6 })).toBe(
			"Per-Instance Memory Override (6 GB)",
		)
		expect(i18n.t("modpacks.installTitle", { name: "Fabulously Optimized" })).toBe(
			"Install Fabulously Optimized",
		)
		expect(i18n.t("news.title")).toBe("News & Events")
		expect(i18n.t("worlds.playWorld")).toBe("Play World")
		expect(i18n.t("servers.addServer")).toBe("Add Server")
		expect(i18n.t("skins.capePreset", { cape: "Migrator" })).toBe("Cape preset: Migrator")
		expect(i18n.t("screenshots.openFolder")).toBe("Open Folder")
		expect(i18n.t("toastPicker.screenPosition")).toBe("Screen Position")
		expect(i18n.t("settings.customTheme.loadedPresetToast", { preset: "Dark" })).toBe(
			"Loaded Dark preset into Custom theme.",
		)
		expect(i18n.t("common.retry")).toBe("Retry")
		expect(i18n.t("instanceDetail.backToSettings")).toBe("Back to Settings")
		expect(i18n.t("instanceExport.sections.mods")).toBe("Mods")
		expect(i18n.t("instanceExport.selectedSummary", { count: 4, size: "1.2 MB" })).toBe(
			"4 files · 1.2 MB",
		)
		expect(i18n.t("instanceExport.clientEnvBadge", { support: "required" })).toBe("C: required")
		expect(i18n.t("common.selectAll")).toBe("Select All")
		expect(i18n.t("common.noResults")).toBe("No results found.")
		expect(i18n.t("instanceDetail.content.loadError", { error: "Disk error" })).toBe(
			"Failed to load content: Disk error",
		)
		expect(i18n.t("instanceDetail.content.updatesCountBtn", { count: 3 })).toBe("Updates (3)")
		expect(i18n.t("instanceDetail.content.upToDate")).toBe(
			"All items in this category are up to date",
		)
	})

	it("falls back untranslated locales to en while syncing document lang attribute", async () => {
		expect(resolveTranslationLocale("en")).toBe("en")
		expect(resolveTranslationLocale("uk")).toBe("en")

		await syncI18nLanguage("uk")

		expect(document.documentElement.lang).toBe("uk")
		expect(i18n.language).toBe("en")
		expect(i18n.t("settings.tabs.language")).toBe("Language")
	})

	it("supplies all required interpolation variables across src translation calls", () => {
		const rawLocale: unknown = JSON.parse(
			fs.readFileSync(path.resolve("public/locales/en.json"), "utf8"),
		)
		if (rawLocale === null || typeof rawLocale !== "object" || Array.isArray(rawLocale)) {
			throw new Error("Expected object root in en.json")
		}
		const flatLocale = flattenLocaleEntries(Object.fromEntries(Object.entries(rawLocale)))
		const files = collectSourceFiles(path.resolve("src"))
		const callRegex = /\b(?:i18n\.)?t\s*\(\s*(["'])([a-zA-Z0-9_.-]+)\1/g
		const violations: string[] = []

		for (const filePath of files) {
			const content = fs.readFileSync(filePath, "utf8")
			for (const match of content.matchAll(callRegex)) {
				const quote = match[1]
				const key = match[2]
				const matchIndex = match.index
				if (!quote || !key || matchIndex === undefined) {
					continue
				}
				const openIdx = content.indexOf("(", matchIndex)
				const argsStr = extractBalancedCallArgs(content, openIdx)
				const quotedKey = `${quote}${key}${quote}`
				const afterKey = argsStr.slice(argsStr.indexOf(quotedKey) + quotedKey.length)
				const enText = flatLocale[key] ?? ""
				const requiredVars = new Set([
					...extractPlaceholderVars(enText),
					...extractPlaceholderVars(afterKey),
				])
				for (const variableName of requiredVars) {
					const varPattern = new RegExp(`(?:^|[{,\\s])${variableName}(?:\\s*[:},]|$)`)
					if (!varPattern.test(afterKey)) {
						const line = content.slice(0, matchIndex).split("\n").length
						const relPath = path.relative(path.resolve("."), filePath).replaceAll("\\", "/")
						violations.push(`${relPath}:${line} (${key}) missing {{${variableName}}}`)
					}
				}
			}
		}

		expect(violations).toEqual([])
	})
})
