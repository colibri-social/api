import { describe, expect, it } from "vitest";
import { fitFileName, fitMessage, fitName, fitRoom } from "./fit.js";

const bytes = (value: string) => {
	return new TextEncoder().encode(value).length;
};

const blob = {
	$type: "blob" as const,
	ref: { $link: "bafyfile" },
	mimeType: "image/png",
	size: 1,
};

describe("fitName", () => {
	it("keeps names within 128 bytes", () => {
		expect(fitName("general")).toBe("general");

		const fitted = fitName("🎉".repeat(100));

		expect(bytes(fitted)).toBeLessThanOrEqual(128);
		expect(fitted.endsWith("...")).toBe(true);
	});
});

describe("fitFileName", () => {
	it("cuts long file names to 256 bytes and keeps the extension", () => {
		const fitted = fitFileName(`${"é".repeat(250)}.png`);

		expect(bytes(fitted)).toBeLessThanOrEqual(256);
		expect(fitted.endsWith("....png")).toBe(true);
	});

	it("drops an extension too long to be one", () => {
		const fitted = fitFileName(`report.${"x".repeat(300)}`);

		expect(bytes(fitted)).toBeLessThanOrEqual(256);
		expect(fitted.startsWith("report.")).toBe(true);
	});
});

describe("fitMessage", () => {
	it("fits author and attachment names", () => {
		const fitted = fitMessage({
			author: { id: "alice-1", name: "ä".repeat(100) },
			text: "hi",
			remoteMessage: "m1",
			createdAt: "2026-12-03T00:00:00.000Z",
			attachments: [{ blob, name: `${"字".repeat(171)}.jpg` }],
		});

		expect(bytes(fitted.author.name)).toBeLessThanOrEqual(128);
		expect(bytes(fitted.attachments?.[0]?.name ?? "")).toBeLessThanOrEqual(256);
		expect(fitted.attachments?.[0]?.name?.endsWith(".jpg")).toBe(true);
	});
});

describe("fitRoom", () => {
	it("fits room and category names", () => {
		const fitted = fitRoom({ id: "room-1", name: "📢".repeat(40), parent: "🗂️".repeat(40) });

		expect(bytes(fitted.name)).toBeLessThanOrEqual(128);
		expect(bytes(fitted.parent ?? "")).toBeLessThanOrEqual(128);
		expect(fitted.id).toBe("room-1");
	});
});
