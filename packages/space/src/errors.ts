const REPO_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
	"RepoNotFound",
	"RepoDeactivated",
	"RepoTakendown",
	"RepoSuspended",
]);

export class XrpcError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly method: string,
		readonly retryAfterSeconds: number | null = null,
	) {
		super(message);
		this.name = "XrpcError";
	}

	get isServerFailure(): boolean {
		return this.status >= 500;
	}

	get isRateLimited(): boolean {
		return this.status === 429;
	}

	get isAuthFailure(): boolean {
		return this.status === 401 || this.status === 403;
	}

	get isExpiredToken(): boolean {
		return this.code === "ExpiredToken";
	}

	get isCredentialRejected(): boolean {
		return (
			this.status === 401 &&
			(this.code === "JwtExpired" ||
				this.code === "CredentialRevoked" ||
				this.code === "BadSpaceSignature" ||
				this.code.startsWith("BadJwt"))
		);
	}

	get isSpaceDeleted(): boolean {
		return this.code === "SpaceDeleted";
	}

	get isNotFound(): boolean {
		return this.status === 404 || this.code.endsWith("NotFound");
	}

	get missingBlob(): string | null {
		const match = /^Could not find blob: (\S+)/.exec(this.message);

		return match?.[1] ?? null;
	}

	get isRecordUriRefused(): boolean {
		return /^Invalid field '(uri|parentUri)': invalid format: AtUri/.test(this.message);
	}

	get isRecordKeyRefused(): boolean {
		return this.status === 400 && this.message.startsWith("Unacceptable slur in record key");
	}

	get isRepoUnavailable(): boolean {
		return (
			REPO_UNAVAILABLE_CODES.has(this.code) ||
			(this.status === 400 && this.message.startsWith("Could not find repo"))
		);
	}
}

export class SpaceCredentialError extends Error {
	constructor(
		readonly space: string,
		readonly reason:
			| "noDelegationToken"
			| "invalidDelegationToken"
			| "credentialRevoked"
			| "badSignature"
			| "hostUnresolvable"
			| "refused"
			| "spaceDeleted"
			| "upstream",
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
		this.name = "SpaceCredentialError";
	}
}

export class SpaceRefError extends Error {
	constructor(value: string) {
		super(`not a space reference: ${value}`);
		this.name = "SpaceRefError";
	}
}
