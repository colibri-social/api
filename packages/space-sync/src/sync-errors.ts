import { SpaceCredentialError, XrpcError } from "@colibri-social/space";

const OPLOG_UNUSABLE = new Set(["InvalidRequest", "CursorNotFound", "RevNotFound"]);
const REPO_GONE = new Set(["RepoTakendown", "RepoSuspended", "RepoDeactivated"]);

export const isRepoGone = (error: unknown): error is XrpcError => {
	return error instanceof XrpcError && REPO_GONE.has(error.code);
};

export const isRepoMissing = (error: unknown): boolean => {
	return error instanceof XrpcError && error.code === "RepoNotFound";
};

export const needsRecovery = (error: unknown): boolean => {
	return error instanceof XrpcError && OPLOG_UNUSABLE.has(error.code);
};

const hostLacksSpaces = (error: unknown): boolean => {
	return (
		error instanceof XrpcError &&
		error.code === "InvalidToken" &&
		error.message.includes("Atproto-Space")
	);
};

const lacksKemKey = (error: unknown): boolean => {
	if (!(error instanceof Error)) return false;
	if (error.name === "MissingKemKeyError") return true;

	return error.cause instanceof Error && error.cause.name === "MissingKemKeyError";
};

export const signalsSpacesUnsupported = (error: unknown): boolean => {
	return hostLacksSpaces(error) || lacksKemKey(error);
};

const causeCode = (error: Error): unknown => {
	const cause = error.cause;

	if (typeof cause !== "object" || cause === null) {
		return undefined;
	}

	return (cause as { code?: unknown }).code;
};

export const hostIncompatibility = (error: unknown): string | null => {
	if (error instanceof XrpcError) {
		if (error.status === 400 && error.message.includes("invalid space URI")) {
			return "invalidSpaceUri";
		}

		if (error.status === 401 && error.message.includes("bad space ref")) {
			return "badSpaceRef";
		}

		if (
			error.status === 401 &&
			error.code === "AuthenticationRequired" &&
			error.message === "authentication required"
		) {
			return "credentialRejected";
		}

		if (error.status === 404 && error.code === "UpstreamFailure") {
			return "hostGone";
		}

		return null;
	}

	if (error instanceof Error && causeCode(error) === "ENOTFOUND") {
		return "hostNotFound";
	}

	return null;
};

export const isMissingDelegation = (error: unknown): boolean => {
	return error instanceof SpaceCredentialError && error.reason === "noDelegationToken";
};

export const isSpaceDeleted = (error: unknown): boolean => {
	return error instanceof SpaceCredentialError && error.reason === "spaceDeleted";
};
