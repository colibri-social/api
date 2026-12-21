import { describe, expect, it } from "vitest";
import { queueRefresh } from "./profile-refresh.js";

const held = () => {
	let release: () => void = () => {};

	const done = new Promise<void>((resolve) => {
		release = resolve;
	});

	return { done, release };
};

describe("queueRefresh", () => {
	it("runs at most four refreshes at once and the rest as slots free up", async () => {
		const gate = held();
		const started: string[] = [];

		for (let index = 0; index < 6; index += 1) {
			queueRefresh(`did:plc:cap${index}`, async () => {
				started.push(`did:plc:cap${index}`);
				await gate.done;
			});
		}

		expect(started).toHaveLength(4);

		gate.release();

		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(started).toHaveLength(6);
	});

	it("refreshes a DID once while it is queued or running", async () => {
		const gate = held();
		let runs = 0;

		const refresh = async () => {
			runs += 1;
			await gate.done;
		};

		queueRefresh("did:plc:once", refresh);
		queueRefresh("did:plc:once", refresh);
		gate.release();

		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(runs).toBe(1);
	});
});
