import { l } from "@atproto/lex-schema";
import type { AuthResult, LexMethodConfig, MethodAuthVerifier, Server } from "@atproto/xrpc-server";
import { WRITE_LIMIT } from "./rate-limits.js";

const withWriteLimit = <C extends { rateLimit?: unknown }>(
	ns: l.Main<l.Procedure | l.Query>,
	config: C,
): C => {
	if (config.rateLimit || l.getMain(ns).type !== "procedure") return config;

	return { ...config, rateLimit: { name: WRITE_LIMIT } };
};

export const route = <M extends l.Procedure | l.Query, A extends AuthResult>(
	server: Server,
	ns: l.Main<M>,
	config: LexMethodConfig<M, A> & { auth: MethodAuthVerifier<A> },
): void => {
	server.add<M, A>(ns, withWriteLimit(ns, config) as never);
};

export const publicRoute = <M extends l.Procedure | l.Query>(
	server: Server,
	ns: l.Main<M>,
	config: LexMethodConfig<M, void>,
): void => {
	server.add<M>(ns, withWriteLimit(ns, config) as never);
};
