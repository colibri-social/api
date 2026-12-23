import { openTestDatabase, type TestDatabase } from "@colibri-social/appview-db";
import { type PdsAdmin, type PdsClient, type PdsSession, XrpcError } from "@colibri-social/space";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommunityCredentials, type PasswordLock } from "./credentials.js";
import { SecretBox } from "./crypto.js";

const PDS = "https://pds.ours.test";
const COMMUNITY = "did:plc:local";
const OWNER = "did:plc:owner";

let database: TestDatabase;
let currentPassword: string;
let resets: number;
let logins: number;
let first: CommunityCredentials;
let second: CommunityCredentials;

const pause = () => {
	return new Promise((resolve) => setTimeout(resolve, 5));
};

const pds = {
	service: PDS,
	login: async ({ password }: { password: string }) => {
		const accepted = password === currentPassword;

		await pause();

		if (!accepted) throw new XrpcError(401, "AuthenticationRequired", "wrong password", "login");

		logins += 1;

		return { did: COMMUNITY } as unknown as PdsSession;
	},
} as unknown as PdsClient;

const admin = {
	getAccountInfo: async () => {
		await pause();

		return { handle: "local.test" };
	},
	updateAccountEmail: async () => {},
	updateAccountPassword: async (_did: string, password: string) => {
		resets += 1;
		currentPassword = password;
		await pause();
	},
} as unknown as PdsAdmin;

const sharedLock = (): PasswordLock => {
	let tail: Promise<unknown> = Promise.resolve();

	return (_community, work) => {
		const result = tail.then(work);

		tail = result.catch(() => {});

		return result;
	};
};

const buildPair = async (): Promise<void> => {
	const secrets = await SecretBox.fromBase64(SecretBox.generateKeyBase64());
	const passwordLock = sharedLock();

	const shared = {
		db: database.db,
		tables: database.tables,
		secrets,
		pds,
		admin,
		passwordLock,
	};

	first = new CommunityCredentials({
		...shared,
		onChanged: (community) => second.dropSession(community),
	});

	second = new CommunityCredentials({
		...shared,
		onChanged: (community) => first.dropSession(community),
	});
};

beforeEach(async () => {
	database = await openTestDatabase();
	currentPassword = "secret";
	resets = 0;
	logins = 0;

	await buildPair();

	await first.store({
		community: COMMUNITY,
		pdsEndpoint: PDS,
		identifier: COMMUNITY,
		password: "secret",
		source: "provisioned",
	});
});

afterEach(async () => {
	await database.destroy();
});

describe("two users of the same credentials", () => {
	it("reset a rejected password once", async () => {
		currentPassword = "changed elsewhere";

		await Promise.all([first.connect(COMMUNITY), second.connect(COMMUNITY)]);

		expect(resets).toBe(1);
		expect((await first.load(COMMUNITY))?.password).toBe(currentPassword);
	});

	it("keep the password given to an owner while the other one signs in", async () => {
		const handingOver = first.handOver(COMMUNITY, {
			email: "owner@example.test",
			handedOverBy: OWNER,
		});

		while (currentPassword === "secret") await new Promise((resolve) => setImmediate(resolve));

		await second.connect(COMMUNITY);

		const { password } = await handingOver;

		expect(currentPassword).toBe(password);
		expect((await second.describe(COMMUNITY))?.handOver?.handedOverBy).toBe(OWNER);
	});

	it("both sign in again after one of them changes the credentials", async () => {
		await Promise.all([first.connect(COMMUNITY), second.connect(COMMUNITY)]);
		await second.connect(COMMUNITY);

		expect(logins).toBe(2);

		currentPassword = "new secret";

		await first.store({
			community: COMMUNITY,
			pdsEndpoint: PDS,
			identifier: COMMUNITY,
			password: currentPassword,
			source: "provisioned",
		});

		await second.connect(COMMUNITY);

		expect(logins).toBe(3);
	});

	it("both stop acting for a community that one of them forgets", async () => {
		await second.connect(COMMUNITY);
		await second.has(COMMUNITY);
		await first.forget(COMMUNITY);

		expect(await second.has(COMMUNITY)).toBe(false);
	});

	it("both stop once the owner has to sign in again", async () => {
		await second.connect(COMMUNITY);
		await first.markNeedsReauth(COMMUNITY);

		await expect(second.connect(COMMUNITY)).rejects.toMatchObject({ failure: "reauthRequired" });
	});
});
