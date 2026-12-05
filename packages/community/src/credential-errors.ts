export type CredentialFailure =
	| "notProvisioned"
	| "rejected"
	| "unrecoverable"
	| "recoveryUnavailable"
	| "reauthRequired"
	| "handOverUnavailable";

export class CommunityCredentialError extends Error {
	constructor(
		readonly community: string,
		readonly failure: CredentialFailure,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
		this.name = "CommunityCredentialError";
	}
}

export class HostAuthorizationLost extends Error {
	constructor(
		readonly community: string,
		options?: { cause?: unknown },
	) {
		super(`the authorization to act as ${community} is gone`, options);
		this.name = "HostAuthorizationLost";
	}
}
