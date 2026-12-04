import { describe, expect, it } from "vitest";
import { colibriChannelLink } from "./links.js";

const SPACE = "did:plc:4xrwwsizzr72idkxus2gkpxv";
const VOICE = "social.colibri.beta.channel.voice";
const TEXT = "social.colibri.beta.channel.text";

describe("colibriChannelLink", () => {
	it("reads a voice channel link", () => {
		expect(
			colibriChannelLink(`https://colibri.social/app/c/${SPACE}/${VOICE}/3n3lkcrwnpo2s`),
		).toEqual({ space: SPACE, channel: "3n3lkcrwnpo2s" });
	});

	it("reads a text channel link on the spaces host with a trailing slash", () => {
		expect(colibriChannelLink(`https://spaces.colibri.social/app/c/${SPACE}/${TEXT}/3lk/`)).toEqual(
			{ space: SPACE, channel: "3lk" },
		);
	});

	it("decodes an encoded DID", () => {
		expect(
			colibriChannelLink(`https://colibri.social/app/c/${encodeURIComponent(SPACE)}/${TEXT}/3lk`),
		).toEqual({ space: SPACE, channel: "3lk" });
	});

	it("ignores other hosts", () => {
		expect(colibriChannelLink(`https://example.com/app/c/${SPACE}/${TEXT}/3lk`)).toBeNull();
	});

	it("ignores thread and message links", () => {
		const base = `https://colibri.social/app/c/${SPACE}/${TEXT}/3lk`;

		expect(colibriChannelLink(`${base}/t/3kthread`)).toBeNull();
		expect(colibriChannelLink(`${base}/m/3kmsg`)).toBeNull();
	});

	it("ignores links that are not channels", () => {
		expect(colibriChannelLink(`https://colibri.social/app/c/${SPACE}/manage/roles`)).toBeNull();
		expect(colibriChannelLink(`https://colibri.social/app/c/${SPACE}/x.y.z/3lk`)).toBeNull();
		expect(colibriChannelLink(`https://colibri.social/app/c/%E0/${TEXT}/3lk`)).toBeNull();
		expect(colibriChannelLink("not a url")).toBeNull();
	});
});
