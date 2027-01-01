import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { dimensionsOf, renderVariant } from "./variants.js";

const stillImage = (width: number, height: number) => {
	return sharp({
		create: { width, height, channels: 3, background: { r: 200, g: 20, b: 20 } },
	})
		.png()
		.toBuffer();
};

const animatedGif = async (width: number, height: number, frames: number) => {
	const pngFrames = await Promise.all(
		Array.from({ length: frames }, (_, index) =>
			sharp({
				create: { width, height, channels: 3, background: { r: index * 10, g: 0, b: 0 } },
			})
				.png()
				.toBuffer(),
		),
	);

	return sharp(pngFrames, { join: { animated: true, across: 1 } })
		.gif()
		.toBuffer();
};

const ANIMATED_AVIF = Buffer.from(
	"AAAALGZ0eXBhdmlzAAAAAGF2aXNhdmlmbXNmMWlzbzhtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAA/sAAAFjAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAABAAAAAQAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAALObW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAlgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAlp0cmFrAAAAaHRraGQBAAADAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAf/////////8AAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAQAAAAEAAAJYAAAAAAABAAAAAAHGbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAGABVxAAAAAAAL2hkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAABQaWN0dXJlSGFuZGxlcgAAAAFvbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAABL3N0YmwAAACcc3RzZAAAAAAAAAABAAAAjGF2MDEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAQABAAEgAAABIAAAAAAAAAAEXTGF2YzYzLjI0LjEwMCBsaWJzdnRhdjEAAAAAAAAAAAAY//8AAAAMYXYxQ4EADAAAAAAKZmllbAEAAAAAEHBhc3AAAAABAAAAAQAAABBjY3N0AAAAAHwAAAAAAAAYc3R0cwAAAAAAAAABAAAAAwAACAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAAA9zZHRwAAAAACAYEAAAABxzdHNjAAAAAAAAAAEAAAABAAAAAwAAAAEAAAAgc3RzegAAAAAAAAAAAAAAAwAAAWMAAAA1AAAAAwAAABRzdGNvAAAAAAAAAAEAAAP7AAABo21kYXQKCwIAAAVVf/xq+YBAMtMCFAC14JDdL+vHFyn5cfBFdwDs8G2XVPkikwnGbm0eRD3dwoj2XcFz3i8T7WDaNxiNwTRKOlCpXWNU+DL3q8dnIYVf2Yh9DfsAtQSPcvwbpW/hW832wtJi2W/spvqtAjfBBpbDsCYkuCa1RImBt3lYrApqIx96uRF7vNjZBX0OBflGzU98SjDAiWNyqQkO1EOmA0lle6oT0KpaoJxllaqrZkqtqW6aGDePXOfpjZtL3Dkj1otVlviheVEUs0iH1yDonA9SsvIVs5Npw2WJjIzq3Red/Sziwc8jbmRYHPCkUIBh3Zm46ciMgT1Nck+ZVUREYghiWJHN7fezUSaBv13ITgl2fMsCctxOn6fDUPGELjGw52xQPLTqqFZmzpKk6O9Qmz34HCDnBI3uozDrgBU/fHl8udvb748NW6QfTqtpNLHSRA9f/R1fe189xQp+6it1p9/QMiAoAgBAAAAd7QIIEEAz7wDAAMpXPYZZM9Qv8v4qQT9xgDIRMAIAAABJO+AAAAY+IAwAl8AaAZg=",
	"base64",
);

const withMajorBrand = (bytes: Uint8Array, brand: string) => {
	const copy = Buffer.from(bytes);

	copy.write(brand, 8, "latin1");

	return copy;
};

describe("renderVariant", () => {
	it("returns the original bytes untouched for the full variant", async () => {
		const bytes = await stillImage(500, 500);
		const rendered = await renderVariant(bytes, "image/png", "full");

		expect(rendered.bytes).toEqual(bytes);
		expect(rendered.mimeType).toBe("image/png");
	});

	it("returns non-image bytes untouched even for a resizable variant", async () => {
		const bytes = new TextEncoder().encode("%PDF-1.4 not really an image");
		const rendered = await renderVariant(bytes, "application/pdf", "thumbnail");

		expect(rendered.bytes).toEqual(bytes);
		expect(rendered.mimeType).toBe("application/pdf");
	});

	it("fits a timeline preview inside 1280px as WebP", async () => {
		const wide = await renderVariant(await stillImage(2560, 1000), "image/png", "timeline");
		const tall = await renderVariant(await stillImage(900, 3000), "image/jpeg", "timeline");
		const small = await renderVariant(await stillImage(640, 480), "image/png", "timeline");

		expect(wide.mimeType).toBe("image/webp");
		expect(await dimensionsOf(wide.bytes)).toEqual({ width: 1280, height: 500 });
		expect(await dimensionsOf(tall.bytes)).toEqual({ width: 384, height: 1280 });
		expect(await dimensionsOf(small.bytes)).toEqual({ width: 640, height: 480 });
	});

	it("keeps a timeline preview of an animated GIF animated", async () => {
		const rendered = await renderVariant(await animatedGif(1600, 800, 3), "image/gif", "timeline");
		const metadata = await sharp(rendered.bytes, { animated: true }).metadata();

		expect(rendered.mimeType).toBe("image/gif");
		expect(metadata.pages).toBe(3);
		expect(metadata.width).toBe(1280);
	});

	it("constrains a thumbnail to a 320px max edge", async () => {
		const bytes = await stillImage(1024, 512);
		const rendered = await renderVariant(bytes, "image/png", "thumbnail");
		const metadata = await sharp(rendered.bytes).metadata();

		expect(Math.max(metadata.width ?? 0, metadata.height ?? 0)).toBe(320);
		expect(rendered.mimeType).toBe("image/webp");
	});

	it("never upscales a thumbnail smaller than the max edge", async () => {
		const bytes = await stillImage(32, 32);
		const rendered = await renderVariant(bytes, "image/png", "thumbnail");
		const metadata = await sharp(rendered.bytes).metadata();

		expect(metadata.width).toBe(32);
		expect(metadata.height).toBe(32);
	});

	it("crops an avatar to a 256x256 square", async () => {
		const bytes = await stillImage(800, 400);
		const rendered = await renderVariant(bytes, "image/png", "avatar");
		const metadata = await sharp(rendered.bytes).metadata();

		expect(metadata.width).toBe(256);
		expect(metadata.height).toBe(256);
	});

	it("never upscales an avatar smaller than 256px", async () => {
		const bytes = await stillImage(100, 50);
		const rendered = await renderVariant(bytes, "image/png", "avatar");
		const metadata = await sharp(rendered.bytes).metadata();

		expect(metadata.width).toBeLessThanOrEqual(100);
		expect(metadata.height).toBeLessThanOrEqual(50);
	});

	it("crops a banner to 1500x500", async () => {
		const bytes = await stillImage(3000, 3000);
		const rendered = await renderVariant(bytes, "image/png", "banner");
		const metadata = await sharp(rendered.bytes).metadata();

		expect(metadata.width).toBe(1500);
		expect(metadata.height).toBe(500);
	});

	it("crops a Space banner to 1500x750", async () => {
		const bytes = await stillImage(1920, 1080);
		const rendered = await renderVariant(bytes, "image/png", "spaceBanner");
		const metadata = await sharp(rendered.bytes).metadata();

		expect(metadata.width).toBe(1500);
		expect(metadata.height).toBe(750);
	});

	it("re-encodes a still raster source to WebP", async () => {
		const bytes = await stillImage(200, 200);
		const rendered = await renderVariant(bytes, "image/png", "avatar");

		expect(rendered.mimeType).toBe("image/webp");

		const metadata = await sharp(rendered.bytes).metadata();

		expect(metadata.format).toBe("webp");
	});

	it("keeps an animated GIF animated after resizing", async () => {
		const gif = await animatedGif(200, 100, 3);
		const rendered = await renderVariant(gif, "image/gif", "thumbnail");

		expect(rendered.mimeType).toBe("image/gif");

		const metadata = await sharp(rendered.bytes, { animated: true }).metadata();

		expect(metadata.pages).toBe(3);
	});

	it("serves an animated AVIF as it is", async () => {
		for (const bytes of [ANIMATED_AVIF, withMajorBrand(ANIMATED_AVIF, "avif")]) {
			const rendered = await renderVariant(bytes, "image/avif", "timeline");

			expect(rendered.mimeType).toBe("image/avif");
			expect(rendered.bytes).toEqual(bytes);
		}
	});

	it("resizes a still AVIF to WebP", async () => {
		const still = await sharp(await stillImage(640, 480))
			.avif()
			.toBuffer();

		const rendered = await renderVariant(still, "image/avif", "thumbnail");
		const metadata = await sharp(rendered.bytes).metadata();

		expect(rendered.mimeType).toBe("image/webp");
		expect(metadata.width).toBe(320);
	});
});

describe("dimensionsOf", () => {
	it("reports the intrinsic width and height of a still image", async () => {
		const bytes = await stillImage(640, 480);

		expect(await dimensionsOf(bytes)).toEqual({ width: 640, height: 480 });
	});

	it("reports a single frame's dimensions for an animated image", async () => {
		const gif = await animatedGif(120, 80, 4);

		expect(await dimensionsOf(gif)).toEqual({ width: 120, height: 80 });
	});

	it("reports the dimensions of an animated AVIF", async () => {
		expect(await dimensionsOf(ANIMATED_AVIF)).toEqual({ width: 64, height: 64 });
	});

	it("returns null for bytes that are not a decodable image", async () => {
		const bytes = new TextEncoder().encode("definitely not an image");

		expect(await dimensionsOf(bytes)).toBeNull();
	});
});
