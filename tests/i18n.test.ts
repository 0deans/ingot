import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
	AVAILABLE_TRANSLATION_LOCALES,
	i18n,
	resolveTranslationLocale,
	syncI18nLanguage,
} from "@/shared/i18n/i18n"
import { APP_LOCALES } from "@/shared/i18n/languages"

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

const readLocaleJson = (filePath: string): Record<string, unknown> => {
	const rawLocale: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
	if (rawLocale === null || typeof rawLocale !== "object" || Array.isArray(rawLocale)) {
		const relPath = path.relative(path.resolve("."), filePath).replaceAll("\\", "/")
		throw new Error(`Expected object root in ${relPath}`)
	}
	return Object.fromEntries(Object.entries(rawLocale))
}

const findMissingLocaleKeys = (
	referenceKeys: readonly string[],
	targetLocale: Record<string, string>,
): string[] => {
	const missing: string[] = []
	for (const key of referenceKeys) {
		if (!Object.hasOwn(targetLocale, key)) {
			missing.push(key)
		}
	}
	return missing
}

const hasLocaleKey = (flatLocale: Record<string, string>, key: string): boolean => {
	return (
		Object.hasOwn(flatLocale, key) ||
		Object.hasOwn(flatLocale, `${key}_one`) ||
		Object.hasOwn(flatLocale, `${key}_other`)
	)
}

const getReferencePlaceholders = (
	referenceFlat: Record<string, string>,
	key: string,
): string | null => {
	if (Object.hasOwn(referenceFlat, key)) {
		return extractPlaceholderVars(referenceFlat[key]).sort().join(",")
	}
	const pluralMatch = /^(.+)_(few|many|zero|two)$/.exec(key)
	if (pluralMatch?.[1]) {
		const base = pluralMatch[1]
		if (Object.hasOwn(referenceFlat, `${base}_other`)) {
			return extractPlaceholderVars(referenceFlat[`${base}_other`]).sort().join(",")
		}
		if (Object.hasOwn(referenceFlat, `${base}_one`)) {
			return extractPlaceholderVars(referenceFlat[`${base}_one`]).sort().join(",")
		}
	}
	return null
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
		expect(i18n.t("servers.addServer")).toBe("New Server")
		expect(i18n.t("skins.title")).toBe("Skins & Wardrobe")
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

	it("enables all app locales and syncs document lang attribute", async () => {
		expect(AVAILABLE_TRANSLATION_LOCALES).toEqual(APP_LOCALES)
		expect(resolveTranslationLocale("en")).toBe("en")
		expect(resolveTranslationLocale("uk")).toBe("uk")

		await syncI18nLanguage("uk")

		expect(document.documentElement.lang).toBe("uk")
		expect(i18n.language).toBe("uk")
	})

	it("reports nested keys missing from a target locale relative to en", () => {
		const reference = flattenLocaleEntries({
			common: { ok: "OK", cancel: "Cancel" },
			settings: { title: "Settings" },
		})
		const target = flattenLocaleEntries({
			common: { ok: "Добре" },
		})
		const missing = findMissingLocaleKeys(Object.keys(reference), target)

		expect(missing).toEqual(["common.cancel", "settings.title"])
	})

	it("ensures all translation JSON files contain every key from en.json", () => {
		const localesDir = path.resolve("public/locales")
		const referencePath = path.join(localesDir, "en.json")
		const referenceFlat = flattenLocaleEntries(readLocaleJson(referencePath))
		const referenceKeys = Object.keys(referenceFlat)

		const localeEntries = fs.readdirSync(localesDir, { withFileTypes: true })
		const otherLocaleFiles = localeEntries
			.filter((entry) => {
				return entry.isFile() && entry.name.endsWith(".json") && entry.name !== "en.json"
			})
			.map((entry) => {
				return entry.name
			})
			.sort()

		const violations: string[] = []
		for (const fileName of otherLocaleFiles) {
			const localePath = path.join(localesDir, fileName)
			const localeFlat = flattenLocaleEntries(readLocaleJson(localePath))
			const missingKeys = findMissingLocaleKeys(referenceKeys, localeFlat)
			for (const key of missingKeys) {
				violations.push(`${fileName}: missing "${key}"`)
			}
		}

		expect(violations).toEqual([])
	})

	it("supplies all required interpolation variables across src translation calls", () => {
		const flatLocale = flattenLocaleEntries(readLocaleJson(path.resolve("public/locales/en.json")))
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

	it("forbids defaultValue options and string fallbacks on translation calls", () => {
		const files = collectSourceFiles(path.resolve("src")).filter((filePath) => {
			return !filePath.endsWith("bindings.ts") && !filePath.endsWith("routeTree.gen.ts")
		})
		const callRegex = /\b(?:i18n\.)?t\s*\(/g
		const violations: string[] = []

		for (const filePath of files) {
			const content = fs.readFileSync(filePath, "utf8")
			for (const match of content.matchAll(callRegex)) {
				const matchIndex = match.index
				if (matchIndex === undefined) {
					continue
				}
				const openIdx = content.indexOf("(", matchIndex)
				const argsStr = extractBalancedCallArgs(content, openIdx)
				if (/\bdefaultValue\s*:/.test(argsStr)) {
					const line = content.slice(0, matchIndex).split("\n").length
					const relPath = path.relative(path.resolve("."), filePath).replaceAll("\\", "/")
					violations.push(`${relPath}:${line} uses defaultValue fallback`)
					continue
				}
				const strFallbackMatch = /^\s*(["'])[a-zA-Z0-9_.-]+\1\s*,\s*(["'])[^"']*\2\s*$/.exec(
					argsStr,
				)
				if (strFallbackMatch) {
					const line = content.slice(0, matchIndex).split("\n").length
					const relPath = path.relative(path.resolve("."), filePath).replaceAll("\\", "/")
					violations.push(`${relPath}:${line} uses string fallback second argument`)
				}
			}
		}

		expect(violations).toEqual([])
	})

	it("defines every static translation key and required dynamic namespace in en.json", () => {
		const flatLocale = flattenLocaleEntries(readLocaleJson(path.resolve("public/locales/en.json")))
		const files = collectSourceFiles(path.resolve("src")).filter((filePath) => {
			return !filePath.endsWith("bindings.ts") && !filePath.endsWith("routeTree.gen.ts")
		})
		const callRegex = /\b(?:i18n\.)?t\s*\(\s*(["'])([a-zA-Z0-9_.-]+)\1/g
		const violations: string[] = []

		for (const filePath of files) {
			const content = fs.readFileSync(filePath, "utf8")
			for (const match of content.matchAll(callRegex)) {
				const key = match[2]
				const matchIndex = match.index
				if (!key || matchIndex === undefined) {
					continue
				}
				if (!hasLocaleKey(flatLocale, key)) {
					const line = content.slice(0, matchIndex).split("\n").length
					const relPath = path.relative(path.resolve("."), filePath).replaceAll("\\", "/")
					violations.push(`${relPath}:${line} missing key "${key}" in en.json`)
				}
			}
		}

		const requiredNamespaces = [
			"servers.storage.",
			"servers.versions.confirmation.",
			"servers.settings.propertyGroups.",
			"servers.settings.propertyLabels.",
			"servers.settings.propertyOptions.",
			"servers.status.",
			"servers.tabs.",
			"modpacks.sources.",
			"modpacks.categories.",
			"modpacks.sorts.",
		]
		const allKeys = Object.keys(flatLocale)
		for (const prefix of requiredNamespaces) {
			const found = allKeys.some((key) => {
				return key.startsWith(prefix)
			})
			if (!found) {
				violations.push(`en.json missing dynamic namespace "${prefix}*"`)
			}
		}

		expect(violations).toEqual([])
	})

	it("keeps placeholder variables consistent across all translation JSON files", () => {
		const localesDir = path.resolve("public/locales")
		const referenceFlat = flattenLocaleEntries(readLocaleJson(path.join(localesDir, "en.json")))
		const otherLocaleFiles = fs
			.readdirSync(localesDir, { withFileTypes: true })
			.filter((entry) => {
				return entry.isFile() && entry.name.endsWith(".json") && entry.name !== "en.json"
			})
			.map((entry) => {
				return entry.name
			})
			.sort()

		const violations: string[] = []
		for (const fileName of otherLocaleFiles) {
			const localeFlat = flattenLocaleEntries(readLocaleJson(path.join(localesDir, fileName)))
			for (const [key, value] of Object.entries(localeFlat)) {
				const expected = getReferencePlaceholders(referenceFlat, key)
				if (expected === null) {
					continue
				}
				const actual = extractPlaceholderVars(value).sort().join(",")
				if (actual !== expected) {
					violations.push(`${fileName}: ${key} placeholders "${actual}" !== "${expected}"`)
				}
			}
		}

		expect(violations).toEqual([])
	})

	it("provides complete CLDR plural forms for Slavic and Romanian locales", () => {
		const localesDir = path.resolve("public/locales")
		const referenceFlat = flattenLocaleEntries(readLocaleJson(path.join(localesDir, "en.json")))
		const pluralBases = new Set<string>()
		for (const key of Object.keys(referenceFlat)) {
			const match = /^(.+)_(?:one|other)$/.exec(key)
			if (match?.[1]) {
				pluralBases.add(match[1])
			}
		}

		const requiredFormsByLocale: Record<string, readonly string[]> = {
			"be.json": ["few", "many"],
			"cs.json": ["few", "many"],
			"pl.json": ["few", "many"],
			"ro.json": ["few"],
			"ru.json": ["few", "many"],
			"uk.json": ["few", "many"],
		}
		const violations: string[] = []
		for (const [fileName, forms] of Object.entries(requiredFormsByLocale)) {
			const localeFlat = flattenLocaleEntries(readLocaleJson(path.join(localesDir, fileName)))
			for (const base of pluralBases) {
				for (const form of forms) {
					const fullKey = `${base}_${form}`
					if (!Object.hasOwn(localeFlat, fullKey)) {
						violations.push(`${fileName}: missing "${fullKey}"`)
					}
				}
			}
		}

		expect(violations).toEqual([])
	})

	it("routes date, number, and collation formatting through shared i18n helpers", () => {
		const files = collectSourceFiles(path.resolve("src")).filter((filePath) => {
			const relPath = path.relative(path.resolve("."), filePath).replaceAll("\\", "/")
			return (
				relPath !== "src/shared/i18n/formatters.ts" &&
				!relPath.endsWith("bindings.ts") &&
				!relPath.endsWith("routeTree.gen.ts")
			)
		})
		const bannedPatterns = [
			/Intl\.(?:NumberFormat|DateTimeFormat|ListFormat|RelativeTimeFormat)\s*\(/,
			/\.toLocaleDateString\s*\(/,
			/\.toLocaleTimeString\s*\(/,
			/\.toLocaleString\s*\(/,
			/\.localeCompare\s*\(/,
		]
		const violations: string[] = []

		for (const filePath of files) {
			const content = fs.readFileSync(filePath, "utf8")
			const relPath = path.relative(path.resolve("."), filePath).replaceAll("\\", "/")
			for (const pattern of bannedPatterns) {
				const match = pattern.exec(content)
				if (match && match.index !== undefined) {
					const line = content.slice(0, match.index).split("\n").length
					violations.push(`${relPath}:${line} matched ${pattern.source}`)
				}
			}
		}

		expect(violations).toEqual([])
	})
})
