type QueryError = { query: string; params: unknown[] };

type SerializedError = {
	message: string;
	stack?: unknown;
	params?: unknown;
	detail?: unknown;
};

type ReportedEvent = {
	exception?: { values?: { value?: string }[] };
};

const QUERY_PREFIX = "Failed query: ";
const PARAMS_PREFIX = "\nparams: ";

const isObject = (value: unknown): value is object => {
	return typeof value === "object" && value !== null;
};

const isErrorLike = (value: unknown): value is SerializedError => {
	return isObject(value) && "message" in value && typeof value.message === "string";
};

const isQueryError = (value: unknown): value is QueryError => {
	return (
		isErrorLike(value) &&
		value.message.startsWith(QUERY_PREFIX) &&
		"query" in value &&
		Array.isArray(value.params)
	);
};

const nestedErrors = (error: object): SerializedError[] => {
	const { cause, errors } = error as { cause?: unknown; errors?: unknown };

	return [cause, errors, ...Object.values(error)].flat().filter(isErrorLike);
};

const queryErrorsIn = (error: unknown, seen = new Set<unknown>()): QueryError[] => {
	if (!isErrorLike(error) || seen.has(error)) return [];

	seen.add(error);

	const nested = nestedErrors(error).flatMap((inner) => queryErrorsIn(inner, seen));

	return isQueryError(error) ? [error, ...nested] : nested;
};

const removeValues = (serialized: SerializedError, values: string[]): void => {
	const clean = (text: string) => {
		return values.reduce((rest, value) => rest.replaceAll(value, ""), text);
	};

	serialized.message = clean(serialized.message);

	if (typeof serialized.stack === "string") serialized.stack = clean(serialized.stack);

	delete serialized.params;
	delete serialized.detail;

	for (const nested of nestedErrors(serialized)) removeValues(nested, values);
};

export const withoutQueryValues = (serialize: (error: Error) => unknown) => {
	return (error: Error): unknown => {
		const serialized = serialize(error);
		const failures = queryErrorsIn(error);

		if (failures.length > 0 && isErrorLike(serialized)) {
			removeValues(
				serialized,
				failures.map(({ params }) => `${PARAMS_PREFIX}${params}`),
			);
		}

		return serialized;
	};
};

export const dropQueryValues = <Event extends ReportedEvent>(event: Event): Event => {
	for (const exception of event.exception?.values ?? []) {
		if (!exception.value?.startsWith(QUERY_PREFIX)) continue;

		exception.value = exception.value.split(PARAMS_PREFIX, 1)[0];
	}

	return event;
};
