import { describe, expect, it } from "vitest"
import {
	createInstanceFormSchema,
	importInstanceFormSchema,
} from "@/features/play/createInstanceSchemas"

describe("createInstanceFormSchema", () => {
	const existingNames = new Set(["survival world", "creative lab"])
	const baseValues = {
		name: "Fabric 1.21.4",
		loader: "vanilla" as const,
		gameVersion: "1.21.4",
		loaderVersion: "",
		group: "",
		colorTag: null,
		iconSpec: null,
	}

	it("accepts valid instance name and game version", () => {
		const schema = createInstanceFormSchema(existingNames)
		const result = schema.safeParse(baseValues)
		expect(result.success).toBe(true)
	})

	it("rejects empty or whitespace-only name", () => {
		const schema = createInstanceFormSchema(existingNames)
		const result = schema.safeParse({
			...baseValues,
			name: "   ",
		})
		expect(result.success).toBe(false)
	})

	it("rejects name longer than 64 characters", () => {
		const schema = createInstanceFormSchema(existingNames)
		const result = schema.safeParse({
			...baseValues,
			name: "a".repeat(65),
		})
		expect(result.success).toBe(false)
	})

	it("rejects case-insensitive duplicate instance names", () => {
		const schema = createInstanceFormSchema(existingNames)
		const result = schema.safeParse({
			...baseValues,
			name: "  Survival World  ",
		})
		expect(result.success).toBe(false)
	})

	it("rejects empty game version", () => {
		const schema = createInstanceFormSchema(existingNames)
		const result = schema.safeParse({
			...baseValues,
			name: "New Instance",
			gameVersion: "  ",
		})
		expect(result.success).toBe(false)
	})

	it("requires loader version for modded loaders", () => {
		const schema = createInstanceFormSchema(existingNames)
		expect(
			schema.safeParse({
				...baseValues,
				loader: "fabric",
				loaderVersion: "",
			}).success,
		).toBe(false)

		expect(
			schema.safeParse({
				...baseValues,
				loader: "fabric",
				loaderVersion: "0.16.10",
			}).success,
		).toBe(true)
	})
})

describe("importInstanceFormSchema", () => {
	it("accepts valid source path and name", () => {
		const result = importInstanceFormSchema.safeParse({
			sourcePath: "C:\\Games\\Prism\\instances\\MyPack",
			name: "MyPack",
		})
		expect(result.success).toBe(true)
	})

	it("rejects empty source path", () => {
		const result = importInstanceFormSchema.safeParse({
			sourcePath: "   ",
			name: "MyPack",
		})
		expect(result.success).toBe(false)
	})

	it("rejects empty or overlong name", () => {
		expect(
			importInstanceFormSchema.safeParse({
				sourcePath: "/tmp/pack",
				name: "",
			}).success,
		).toBe(false)

		expect(
			importInstanceFormSchema.safeParse({
				sourcePath: "/tmp/pack",
				name: "x".repeat(65),
			}).success,
		).toBe(false)
	})
})
