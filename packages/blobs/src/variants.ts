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

	return imageJobs.run(() => resize(bytes, mimeType, variant));
};

export const dimensionsOf = async (bytes: Uint8Array): Promise<Dimensions | null> => {
	try {
		const metadata = await imageJobs.run(() => sharp(bytes).metadata());
		const width = metadata.width;
		const height = metadata.pageHeight ?? metadata.height;

		if (!width || !height) return null;

		return { width, height };
	} catch {
		return null;
	}
};
