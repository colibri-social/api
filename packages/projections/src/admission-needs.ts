import type { AdmissionNeed } from "./context.js";

const NO_NEEDS: readonly AdmissionNeed[] = [];
const ATTACHING: readonly AdmissionNeed[] = ["attach"];

const nonEmptyList = (value: unknown): boolean => {
	return Array.isArray(value) && value.length > 0;
};

const forwardedAttachments = (value: Record<string, unknown>): unknown => {
	const forward = value.forward;

	if (!forward || typeof forward !== "object") return undefined;

	return (forward as Record<string, unknown>).attachments;
};

export const messageAdmissionNeeds = (value: unknown): readonly AdmissionNeed[] => {
	if (!value || typeof value !== "object") return NO_NEEDS;

	const record = value as Record<string, unknown>;

	if (nonEmptyList(record.attachments)) return ATTACHING;
	if (nonEmptyList(forwardedAttachments(record))) return ATTACHING;

	return NO_NEEDS;
};
