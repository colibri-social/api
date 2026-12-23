import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, readPolyfillBucket } from "./config.js";

const REQUIRED = {
	PUBLIC_URL: "https://appview.example.com",
	SIGNING_KEY: "a".repeat(64),
	CREDENTIAL_ENCRYPTION_KEY: "not-checked-here",
	PDS_URL: "https://pds.example.com",
	COMMUNITY_HANDLE_DOMAIN: "communities.example.com",
};

const load = (appviewDid: string) => {
	return loadConfig({ ...REQUIRED, APPVIEW_DID: appviewDid });
};

describe("APPVIEW_DID", () => {
	it("accepts a hostname, with or without a port", () => {
		expect(load("did:web:appview.example.com").APPVIEW_DID).toBe("did:web:appview.example.com");
		expect(load("did:web:localhost%3A8000").APPVIEW_DID).toBe("did:web:localhost%3A8000");
	});

	it("refuses a bare IP, which a PDS will not accept as a service-auth audience", () => {
		expect(() => load("did:web:127.0.0.1%3A8000")).toThrow(ConfigError);
		expect(() => load("did:web:127.0.0.1")).toThrow(ConfigError);
		expect(() => load("did:web:10.0.0.7%3A3000")).toThrow(ConfigError);
	});

	it("names the working alternative in the error, so the fix does not need a search", () => {
		expect(() => load("did:web:127.0.0.1%3A8000")).toThrow(/did:web:appview\.example\.com/);
	});

	it("still refuses a DID that is not a did:web at all", () => {
		expect(() => load("did:plc:mprdjqjluoswa7awzggaggj3")).toThrow(ConfigError);
	});
});

describe("LABELER_DID", () => {
	const withLabeler = (labeler: string | undefined) => {
		return loadConfig({
			...REQUIRED,
			APPVIEW_DID: "did:web:api.example.com",
			LABELER_DID: labeler,
		}).LABELER_DID;
	};

	it("defaults to Colibri's labeler and turns off when it is empty", () => {
		expect(withLabeler(undefined)).toBe("did:plc:hgxdb52zedcotcvqstj6eob4");
		expect(withLabeler("did:web:labels.example")).toBe("did:web:labels.example");
		expect(withLabeler("")).toBeUndefined();
		expect(() => withLabeler("labels.example")).toThrow(ConfigError);
	});
});

describe("APPVIEW_DID_ALIASES", () => {
	const withAliases = (aliases: string | undefined) => {
		return loadConfig({
			...REQUIRED,
			APPVIEW_DID: "did:web:api.example.com",
			APPVIEW_DID_ALIASES: aliases,
		});
	};

	it("answers as the primary DID alone when no alias is set", () => {
		expect(withAliases(undefined).appviewDids).toEqual(["did:web:api.example.com"]);
		expect(withAliases("").appviewDids).toEqual(["did:web:api.example.com"]);
	});

	it("lists the primary DID first, then each alias once", () => {
		const config = withAliases(
			" did:web:old-api.example.com, did:web:api.example.com,did:web:old-api.example.com",
		);

		expect(config.appviewDids).toEqual(["did:web:api.example.com", "did:web:old-api.example.com"]);
	});

	it("validates each alias like APPVIEW_DID", () => {
		expect(() => withAliases("did:web:10.0.0.7")).toThrow(ConfigError);
		expect(() => withAliases("did:plc:mprdjqjluoswa7awzggaggj3")).toThrow(ConfigError);
	});
});

describe("SYNC_THREAD", () => {
	const withThread = (value: string | undefined, databaseUrl: string) => {
		return loadConfig({
			...REQUIRED,
			APPVIEW_DID: "did:web:appview.example.com",
			SYNC_THREAD: value,
			DATABASE_URL: databaseUrl,
		}).SYNC_THREAD;
	};

	it("is off unless it's set", () => {
		expect(withThread(undefined, "postgres://db/colibri")).toBe(false);
		expect(withThread("true", "postgres://db/colibri")).toBe(true);
	});

	it("needs Postgres", () => {
		expect(() => withThread("true", "file:./data/colibri.db")).toThrow(/needs a Postgres/);
	});
});

describe("DEFAULT_COMMUNITY_DID", () => {
	const withDefault = (value: string | undefined) => {
		return loadConfig({
			...REQUIRED,
			APPVIEW_DID: "did:web:appview.example.com",
			DEFAULT_COMMUNITY_DID: value,
		});
	};

	it("is off when unset or empty", () => {
		expect(withDefault(undefined).DEFAULT_COMMUNITY_DID).toBeUndefined();
		expect(withDefault("").DEFAULT_COMMUNITY_DID).toBeUndefined();
	});

	it("accepts a DID", () => {
		expect(withDefault("did:plc:mprdjqjluoswa7awzggaggj3").DEFAULT_COMMUNITY_DID).toBe(
			"did:plc:mprdjqjluoswa7awzggaggj3",
		);
	});

	it("refuses a value that is not a DID", () => {
		expect(() => withDefault("colibri.social")).toThrow(ConfigError);
	});
});

describe("APNs", () => {
	const withApns = (env: Record<string, string>) => {
		return loadConfig({ ...REQUIRED, APPVIEW_DID: "did:web:appview.example.com", ...env });
	};

	it("enables apns when key, key ID and team ID are all set", () => {
		const config = withApns({
			APNS_KEY: "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----",
			APNS_KEY_ID: "KEY1234567",
			APNS_TEAM_ID: "TEAM123456",
		});

		expect(config.pushProviders).toContain("apns");

		expect(config.notifications.apns).toEqual({
			key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
			keyId: "KEY1234567",
			teamId: "TEAM123456",
			topic: "social.colibri.app",
		});
	});

	it("accepts a base64-encoded key", () => {
		const pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----";

		const config = withApns({
			APNS_KEY: Buffer.from(pem).toString("base64"),
			APNS_KEY_ID: "KEY1234567",
			APNS_TEAM_ID: "TEAM123456",
		});

		expect(config.notifications.apns?.key).toBe(pem);
	});

	it("stays off while any part of the key is missing", () => {
		const config = withApns({ APNS_KEY: "key", APNS_KEY_ID: "KEY1234567" });

		expect(config.pushProviders).not.toContain("apns");
		expect(config.notifications.apns).toBeUndefined();
	});
});

describe("PUSH_ACTION_SECRET", () => {
	const withSecret = (value: string | undefined) => {
		return loadConfig({
			...REQUIRED,
			APPVIEW_DID: "did:web:appview.example.com",
			PUSH_ACTION_SECRET: value,
		});
	};

	it("is optional, and an empty value counts as unset", () => {
		expect(withSecret(undefined).PUSH_ACTION_SECRET).toBeUndefined();
		expect(withSecret("").PUSH_ACTION_SECRET).toBeUndefined();
	});

	it("accepts a secret of at least 32 characters", () => {
		const secret = "c".repeat(44);

		expect(withSecret(secret).PUSH_ACTION_SECRET).toBe(secret);
	});

	it("refuses a short secret", () => {
		expect(() => withSecret("short")).toThrow(/openssl rand -base64 32/);
	});
});

describe("ROLES", () => {
	const withRoles = (value: string | undefined) => {
		return loadConfig({
			...REQUIRED,
			APPVIEW_DID: "did:web:appview.example.com",
			ROLES: value,
		});
	};

	it("runs every role except failover when unset", () => {
		expect(withRoles(undefined).ROLES).toEqual(["main", "api", "live", "voice"]);
		expect(withRoles("").ROLES).toEqual(["main", "api", "live", "voice"]);
	});

	it("parses a comma-separated list and drops duplicates", () => {
		expect(withRoles("api, live,api").ROLES).toEqual(["api", "live"]);
	});

	it("refuses an unknown role", () => {
		expect(() => withRoles("api,writer")).toThrow(/unknown role writer/);
	});
});

describe("telemetry opt-out", () => {
	const withEnv = (env: Record<string, string>) => {
		return loadConfig({
			...REQUIRED,
			APPVIEW_DID: "did:web:appview.example.com",
			NODE_ENV: "production",
			...env,
		});
	};

	it("is on by default in production", () => {
		expect(withEnv({}).telemetryEnabled).toBe(true);
	});

	it("is off outside production", () => {
		expect(withEnv({ NODE_ENV: "development" }).telemetryEnabled).toBe(false);
		expect(withEnv({ NODE_ENV: "test" }).telemetryEnabled).toBe(false);
	});

	it("turns off for any non-empty value other than 0", () => {
		expect(withEnv({ COLIBRI_TELEMETRY_DISABLED: "1" }).telemetryEnabled).toBe(false);
		expect(withEnv({ COLIBRI_TELEMETRY_DISABLED: "true" }).telemetryEnabled).toBe(false);
		expect(withEnv({ COLIBRI_TELEMETRY_DISABLED: "0" }).telemetryEnabled).toBe(true);
	});

	it("honors DO_NOT_TRACK", () => {
		expect(withEnv({ DO_NOT_TRACK: "1" }).telemetryEnabled).toBe(false);
	});
});

describe("cluster defaults", () => {
	it("drains for 120 minutes and queues writes for 90 seconds", () => {
		const config = loadConfig({ ...REQUIRED, APPVIEW_DID: "did:web:appview.example.com" });

		expect(config.DRAIN_GRACE_MINUTES).toBe(120);
		expect(config.WRITE_QUEUE_SECONDS).toBe(90);
	});
});

describe("POLYFILL_S3_*", () => {
	const withBucket = (values: Record<string, string>) => {
		return loadConfig({ ...REQUIRED, APPVIEW_DID: "did:web:appview.example.com", ...values });
	};

	it("leaves polyfill blob storage off without a bucket", () => {
		expect(withBucket({}).polyfillBucket).toBeNull();
	});

	it("builds the bucket config from the environment", () => {
		expect(
			withBucket({
				POLYFILL_S3_ENDPOINT: "https://s3.example.com",
				POLYFILL_S3_BUCKET: "colibri-blobs",
				POLYFILL_S3_ACCESS_KEY_ID: "key",
				POLYFILL_S3_SECRET_ACCESS_KEY: "secret",
				POLYFILL_S3_FORCE_PATH_STYLE: "true",
			}).polyfillBucket,
		).toEqual({
			endpoint: "https://s3.example.com",
			region: "us-east-1",
			bucket: "colibri-blobs",
			accessKeyId: "key",
			secretAccessKey: "secret",
			forcePathStyle: true,
		});
	});

	it("refuses a bucket without credentials", () => {
		expect(() => withBucket({ POLYFILL_S3_BUCKET: "colibri-blobs" })).toThrow(
			/POLYFILL_S3_ACCESS_KEY_ID/,
		);
	});

	const SHARED_BUCKET = {
		POLYFILL_S3_CLUSTER_ENDPOINT: "http://100.64.0.1:8333",
		POLYFILL_S3_BUCKET: "colibri-blobs",
		POLYFILL_S3_ACCESS_KEY_ID: "key",
		POLYFILL_S3_SECRET_ACCESS_KEY: "secret",
		POLYFILL_S3_FORCE_PATH_STYLE: "true",
	};

	it("points the main node at its own endpoint", () => {
		expect(
			withBucket({
				...SHARED_BUCKET,
				ROLES: "main,api",
				POLYFILL_S3_ENDPOINT: "http://seaweedfs:8333",
			}).polyfillBucket?.endpoint,
		).toBe("http://seaweedfs:8333");
	});

	it("points other nodes at the cluster endpoint", () => {
		expect(
			withBucket({
				...SHARED_BUCKET,
				ROLES: "api,live",
				POLYFILL_S3_ENDPOINT: "http://seaweedfs:8333",
			}).polyfillBucket,
		).toEqual({
			endpoint: "http://100.64.0.1:8333",
			region: "us-east-1",
			bucket: "colibri-blobs",
			accessKeyId: "key",
			secretAccessKey: "secret",
			forcePathStyle: true,
		});
	});

	it("points a failover node at the cluster endpoint", () => {
		expect(withBucket({ ...SHARED_BUCKET, ROLES: "failover,api" }).polyfillBucket?.endpoint).toBe(
			"http://100.64.0.1:8333",
		);
	});

	it("lets another node use its own endpoint without a cluster endpoint", () => {
		expect(
			withBucket({
				...SHARED_BUCKET,
				ROLES: "api",
				POLYFILL_S3_CLUSTER_ENDPOINT: "",
				POLYFILL_S3_ENDPOINT: "http://blobs.internal:8333",
			}).polyfillBucket?.endpoint,
		).toBe("http://blobs.internal:8333");
	});

	it("leaves other nodes on the main node without any endpoint", () => {
		expect(
			withBucket({
				...SHARED_BUCKET,
				ROLES: "api",
				POLYFILL_S3_CLUSTER_ENDPOINT: "",
			}).polyfillBucket,
		).toBeNull();
	});
});

describe("readPolyfillBucket", () => {
	it("reads the bucket from the POLYFILL_S3_ settings alone", () => {
		expect(
			readPolyfillBucket({
				POLYFILL_S3_ENDPOINT: "http://blobs:8333",
				POLYFILL_S3_BUCKET: "colibri",
				POLYFILL_S3_ACCESS_KEY_ID: "key",
				POLYFILL_S3_SECRET_ACCESS_KEY: "secret",
				POLYFILL_S3_FORCE_PATH_STYLE: "true",
			}),
		).toEqual({
			endpoint: "http://blobs:8333",
			region: "us-east-1",
			bucket: "colibri",
			accessKeyId: "key",
			secretAccessKey: "secret",
			forcePathStyle: true,
		});
	});

	it("returns null without bucket settings", () => {
		expect(readPolyfillBucket({})).toBeNull();
	});

	it("uses the cluster endpoint without a local one", () => {
		expect(
			readPolyfillBucket({
				POLYFILL_S3_CLUSTER_ENDPOINT: "http://100.64.0.1:8333",
				POLYFILL_S3_BUCKET: "colibri",
				POLYFILL_S3_ACCESS_KEY_ID: "key",
				POLYFILL_S3_SECRET_ACCESS_KEY: "secret",
			})?.endpoint,
		).toBe("http://100.64.0.1:8333");
	});

	it("rejects a partial bucket", () => {
		expect(() => readPolyfillBucket({ POLYFILL_S3_BUCKET: "colibri" })).toThrow(ConfigError);
	});
});
