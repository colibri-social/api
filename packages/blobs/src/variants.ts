import sharp from "sharp";
import { createGate } from "./gate.js";
import type { AllowedMimeType } from "./mime.js";

sharp.cache(false);
sharp.concurrency(1);

const DEFAULT_IMAGE_JOBS = 2;

const imageJobs = createGate(DEFAULT_IMAGE_JOBS);

export const limitImageJobs = (limit: number): void => {
	imageJobs.resize(limit);
};

export const VARIANTS = [
	"thumbnail",
	"timeline",
	"avatar",
	"banner",
	"spaceBanner",
	"full",
] as const;

export type Variant = (typeof VARIANTS)[number];

export const isVariant = (value: string): value is Variant => {
	return (VARIANTS as readonly string[]).includes(value);
};

export type Dimensions = {
	width: number;
	height: number;
};

export type RenderedVariant = {
	bytes: Uint8Array;
	mimeType: string;
};

const RESIZABLE_MIME_TYPES = new Set<AllowedMimeType>([
	"image/jpeg",
	"image/png",
	"image/gif",
	"image/webp",
	"image/avif",
]);

export const isResizableImage = (mimeType: string): boolean => {
	return RESIZABLE_MIME_TYPES.has(mimeType as AllowedMimeType);
};

const BRAND_BYTES = 4;
const MAJOR_BRAND_OFFSET = 8;
const COMPATIBLE_BRANDS_OFFSET = 16;

const isAvifSequence = (bytes: Uint8Array): boolean => {
	const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	if (buffer.length < COMPATIBLE_BRANDS_OFFSET) return false;
	if (buffer.toString("latin1", 4, 8) !== "ftyp") return false;

	const end = Math.min(buffer.readUInt32BE(0), buffer.length);

	const brandAt = (offset: number) => {
		return buffer.toString("latin1", offset, offset + BRAND_BYTES);
	};

	if (brandAt(MAJOR_BRAND_OFFSET) === "avis") return true;

	for (let at = COMPATIBLE_BRANDS_OFFSET; at + BRAND_BYTES <= end; at += BRAND_BYTES) {
		if (brandAt(at) === "avis") return true;
	}

	return false;
};

const asStillAvif = (bytes: Uint8Array): Uint8Array => {
	const still = Buffer.from(bytes);

	still.write("avif", MAJOR_BRAND_OFFSET, "latin1");

	return still;
};

type Bounds = {
	width: number;
	height: number;
	fit: "inside" | "cover";
};

const boundsFor = (variant: Exclude<Variant, "full">): Bounds => {
	if (variant === "thumbnail") return { width: 320, height: 320, fit: "inside" };
	if (variant === "timeline") return { width: 1280, height: 1280, fit: "inside" };
	if (variant === "avatar") return { width: 256, height: 256, fit: "cover" };
	if (variant === "spaceBanner") return { width: 1500, height: 750, fit: "cover" };

	return { width: 1500, height: 500, fit: "cover" };
};

const animatedFormatFor = (mimeType: string): "gif" | "webp" => {
	return mimeType === "image/gif" ? "gif" : "webp";
};

const resize = async (
	bytes: Uint8Array,
	mimeType: string,
	variant: Exclude<Variant, "full">,
): Promise<RenderedVariant> => {
	const probe = sharp(bytes, { animated: true });
	const metadata = await probe.metadata();
	const animated = (metadata.pages ?? 1) > 1;
	const bounds = boundsFor(variant);

	const pipeline = sharp(bytes, { animated }).resize({
		width: bounds.width,
		height: bounds.height,
		fit: bounds.fit,
		withoutEnlargement: true,
	});

	if (animated) {
		const outputFormat = animatedFormatFor(mimeType);
		const outBytes = await pipeline.toFormat(outputFormat).toBuffer();

		return { bytes: outBytes, mimeType: `image/${outputFormat}` };
	}

	const outBytes = await pipeline.toFormat("webp").toBuffer();

	return { bytes: outBytes, mimeType: "image/webp" };
};

export const renderVariant = async (
	bytes: Uint8Array,
	mimeType: string,
	variant: Variant,
): Promise<RenderedVariant> => {
	if (variant === "full" || !isResizableImage(mimeType)) {
		return { bytes, mimeType };
	}

	if (isAvifSequence(bytes)) return { bytes, mimeType: "image/avif" };

	return imageJobs.run(() => resize(bytes, mimeType, variant));
};

export const dimensionsOf = async (bytes: Uint8Array): Promise<Dimensions | null> => {
	try {
		const readable = isAvifSequence(bytes) ? asStillAvif(bytes) : bytes;
		const metadata = await imageJobs.run(() => sharp(readable).metadata());
		const width = metadata.width;
		const height = metadata.pageHeight ?? metadata.height;

		if (!width || !height) return null;

		return { width, height };
	} catch {
		return null;
	}
};
