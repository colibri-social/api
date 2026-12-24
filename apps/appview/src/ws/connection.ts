import type { IncomingHttpHeaders } from "node:http";
import type { WebSocket } from "ws";
import { count } from "../metrics.js";

export type ServerFrame = { $type: string } & Record<string, unknown>;

export type FrameForViewer = (did: string) => ServerFrame;

export type ChannelFrame = ServerFrame | FrameForViewer;

type HintBudget = {
	count: number;
	windowStartedAt: number;
};

export type Connection = {
	id: string;
	socket: WebSocket;
	did: string;
	alive: boolean;
	hints: HintBudget;
	holds: Set<string>;
	grants: Map<string, Set<string>>;
	access: Map<string, string>;
	client: ClientInfo;
};

export type ClientInfo = {
	origin: string | null;
	userAgent: string | null;
};

const firstHeader = (value: string | string[] | undefined): string | null => {
	const first = Array.isArray(value) ? value[0] : value;

	return first ? first.slice(0, 200) : null;
};

export const clientInfo = (headers: IncomingHttpHeaders): ClientInfo => {
	return {
		origin: firstHeader(headers.origin),
		userAgent: firstHeader(headers["user-agent"]),
	};
};

export const isOpen = ({ socket }: Connection): boolean => {
	return socket.readyState === socket.OPEN;
};

export const sendFrame = (connection: Connection, frame: ServerFrame): void => {
	if (!isOpen(connection)) return;

	connection.socket.send(JSON.stringify(frame));
	count("eventFrames", { type: frame.$type.split("#")[1] ?? frame.$type });
};

export const sendError = (connection: Connection, error: string, message: string): void => {
	sendFrame(connection, {
		$type: "social.colibri.beta.sync.defs#error",
		error,
		message,
	});
};
