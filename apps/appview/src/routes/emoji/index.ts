import { social } from "@colibri-social/lexicons";
import { publicRoute, route } from "../../route.js";
import type { RouteDeps } from "../types.js";
import { handleGetLibrary, handlePutFollow } from "./follow.js";
import { handleDeleteEmoji, handleRenameEmoji, handleUploadEmoji } from "./items.js";
import { handleCreatePack, handleDeletePack, handleUpdatePack } from "./packs.js";
import { handleGetCatalog, handleGetEmojis } from "./read.js";

export const registerEmojiRoutes = ({ server, ctx, auth }: RouteDeps): void => {
	const json = <T>(body: T) => {
		return { encoding: "application/json" as const, body };
	};

	publicRoute(server, social.colibri.beta.emoji.getCatalog, {
		handler: async ({ params }) => json(await handleGetCatalog(ctx, params.owner)),
	});

	publicRoute(server, social.colibri.beta.emoji.getEmojis, {
		handler: async ({ params }) => json(await handleGetEmojis(ctx, params.uris)),
	});

	route(server, social.colibri.beta.emoji.getLibrary, {
		auth: auth.required,
		handler: async ({ auth: caller }) => json(await handleGetLibrary(ctx, caller.credentials.did)),
	});

	route(server, social.colibri.beta.emoji.putFollow, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) =>
			json(await handlePutFollow(ctx, caller.credentials.did, input.body)),
	});

	route(server, social.colibri.beta.emoji.upload, {
		auth: auth.required,
		handler: async ({ params, input, auth: caller }) =>
			json(
				await handleUploadEmoji(
					ctx,
					ctx.writer,
					caller.credentials.did,
					{
						community: params.community,
						name: params.name,
						...(params.pack ? { pack: params.pack } : {}),
						...(params.provider ? { provider: params.provider } : {}),
					},
					input.body as AsyncIterable<Uint8Array> | Uint8Array,
				),
			),
	});

	route(server, social.colibri.beta.emoji.rename, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) =>
			json(await handleRenameEmoji(ctx, ctx.writer, caller.credentials.did, input.body)),
	});

	route(server, social.colibri.beta.emoji.delete, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) =>
			json(await handleDeleteEmoji(ctx, ctx.writer, caller.credentials.did, input.body)),
	});

	route(server, social.colibri.beta.emoji.createPack, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) =>
			json(await handleCreatePack(ctx, ctx.writer, caller.credentials.did, input.body)),
	});

	route(server, social.colibri.beta.emoji.updatePack, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) =>
			json(await handleUpdatePack(ctx, ctx.writer, caller.credentials.did, input.body)),
	});

	route(server, social.colibri.beta.emoji.deletePack, {
		auth: auth.required,
		handler: async ({ input, auth: caller }) =>
			json(await handleDeletePack(ctx, ctx.writer, caller.credentials.did, input.body)),
	});
};
