import {
	COLLECTIONS,
	type CommunitySpaces,
	channelSpace,
	communitySpaces,
	PERMISSIONS,
	SELF,
	SPACE_TYPES,
	spaceUri,
	threadSpace,
} from "@colibri-social/lexicons";
import {
	managedspacePolicy,
	memberspacePolicy,
	nextTid,
	type PdsAdmin,
	type PdsClient,
	type SpacePolicy,
	XrpcError,
} from "@colibri-social/space";
import type { PermissionOverride } from "./authz.js";
import type { CommunityCredentials, CommunityHost } from "./credentials.js";
import { generateHandlePrefix, generatePassword } from "./crypto.js";
import { defaultRoleRecord } from "./heal.js";
import { writeHostRecord } from "./host-record.js";
import type { SpaceRegistry } from "./spaces.js";

export type ProvisionStep =
	| "verifyingCredentials"
	| "creatingAccount"
	| "creatingSpaces"
	| "writingProfile"
	| "creatingOwnerRole"
	| "creatingStarterChannels"
	| "done"
	| "failed";

export type ProvisionProgress = {
	step: ProvisionStep;
	completed: number;
	total: number;
	community?: string;
	message?: string;
};

export type ProvisionRequest = {
	name: string;
	description?: string;
	creator: string;
	discoverable?: boolean;
	requiresApprovalToJoin?: boolean;
	overrideUserNameColors?: boolean;
};

export type AdoptRequest = {
	did: string;
	pdsEndpoint: string;
	identifier: string;
	password: string;
	name: string;
	description?: string;
	creator: string;
	discoverable?: boolean;
	requiresApprovalToJoin?: boolean;
};

export type AuthorizedAdoptRequest = Omit<AdoptRequest, "pdsEndpoint" | "identifier" | "password">;

export type ProvisionedCommunity = {
	did: string;
	handle: string;
	spaces: CommunitySpaces;
	ownerRole: string;
	memberRole: string;
	channels: { text: string; voice: string };
};

export type ProvisionerDeps = {
	pds: PdsClient;
	admin: PdsAdmin | null;
	credentials: CommunityCredentials;
	spaces: SpaceRegistry;
	handleDomain: string;
	appviewService: string;
	requiresInviteCode?: boolean;
	emailDomain?: string;
	now?: () => Date;
};

export class ProvisioningRefused extends Error {
	constructor(
		readonly reason: "identityMismatch" | "alreadyASpaceCommunity" | "adminUnavailable",
		message: string,
	) {
		super(message);
		this.name = "ProvisioningRefused";
	}
}

const TOTAL_STEPS = 5;

const COMMUNITY_SPACE_TYPES = [
	SPACE_TYPES.communityProfile,
	SPACE_TYPES.communityConfiguration,
	SPACE_TYPES.communityMembers,
	SPACE_TYPES.communityModeration,
] as const;

const HANDLE_ATTEMPTS = 5;

const isHandleUnavailable = (error: unknown): boolean => {
	return error instanceof XrpcError && error.code === "HandleNotAvailable";
};

const isSpaceAlreadyCreated = (error: unknown): boolean => {
	return (
		error instanceof XrpcError &&
		error.status >= 400 &&
		error.status < 500 &&
		/exists/i.test(`${error.code} ${error.message}`)
	);
};

export class CommunityProvisioner {
	private readonly now: () => Date;

	constructor(private readonly deps: ProvisionerDeps) {
		this.now = deps.now ?? (() => new Date());
	}

	private get appviewDid(): string {
		return this.deps.appviewService.split("#")[0] as string;
	}

	private policiesFor(spaceType: string, discoverable: boolean): { policy: SpacePolicy } {
		const profileIsPublic = spaceType === SPACE_TYPES.communityProfile && discoverable;

		return {
			policy: profileIsPublic
				? memberspacePolicy({ publicRead: true })
				: managedspacePolicy(this.deps.appviewService),
		};
	}

	async create(
		request: ProvisionRequest,
		onProgress?: (progress: ProvisionProgress) => void,
	): Promise<ProvisionedCommunity> {
		const admin = this.deps.admin;

		if (!admin) {
			throw new ProvisioningRefused(
				"adminUnavailable",
				"no PDS admin password is configured, so accounts cannot be provisioned here",
			);
		}

		const report = (step: ProvisionStep, completed: number, community?: string) => {
			return onProgress?.({
				step,
				completed,
				total: TOTAL_STEPS,
				...(community ? { community } : {}),
			});
		};

		report("creatingAccount", 0);

		const { did, handle, password } = await this.createStoredAccount(admin);

		const session = await this.deps.pds.login({ identifier: handle, password });
		const seeded = await this.seed({ pds: this.deps.pds, session }, did, request, report, 1);

		return { did, handle, ...seeded };
	}

	async createBareAccount(): Promise<{ did: string; handle: string }> {
		const admin = this.deps.admin;

		if (!admin) {
			throw new ProvisioningRefused(
				"adminUnavailable",
				"no PDS admin password is configured, so accounts cannot be provisioned here",
			);
		}

		const { did, handle } = await this.createStoredAccount(admin);

		return { did, handle };
	}

	private async createStoredAccount(
		admin: PdsAdmin,
	): Promise<{ did: string; handle: string; password: string }> {
		const password = generatePassword();

		const inviteCode = this.deps.requiresInviteCode
			? (await admin.createInviteCode(1)).code
			: undefined;

		const { account, handle } = await this.createAccount(admin, password, inviteCode);

		await this.deps.credentials.store({
			community: account.did,
			pdsEndpoint: this.deps.pds.service,
			identifier: handle,
			password,
			source: "provisioned",
		});

		return { did: account.did, handle, password };
	}

	async adopt(
		request: AdoptRequest,
		onProgress?: (progress: ProvisionProgress) => void,
	): Promise<ProvisionedCommunity> {
		const pds = this.deps.credentials.clientFor(request.pdsEndpoint);

		const session = await pds.login({
			identifier: request.identifier,
			password: request.password,
		});

		return this.adoptWith(
			{ pds, session },
			request,
			() =>
				this.deps.credentials.store({
					community: request.did,
					pdsEndpoint: request.pdsEndpoint,
					identifier: request.identifier,
					password: request.password,
					source: "registered",
				}),
			onProgress,
		);
	}

	async adoptAuthorized(
		host: CommunityHost,
		request: AuthorizedAdoptRequest,
		onProgress?: (progress: ProvisionProgress) => void,
	): Promise<ProvisionedCommunity> {
		return this.adoptWith(
			host,
			request,
			() =>
				this.deps.credentials.storeOAuth({
					community: request.did,
					pdsEndpoint: host.pds.service,
					identifier: host.session.handle,
					connectedBy: request.creator,
				}),
			onProgress,
		);
	}

	private async adoptWith(
		host: CommunityHost,
		request: Omit<AdoptRequest, "pdsEndpoint" | "identifier" | "password">,
		remember: () => Promise<void>,
		onProgress?: (progress: ProvisionProgress) => void,
	): Promise<ProvisionedCommunity> {
		const report = (step: ProvisionStep, completed: number, community?: string) => {
			return onProgress?.({
				step,
				completed,
				total: TOTAL_STEPS,
				...(community ? { community } : {}),
			});
		};

		report("verifyingCredentials", 0);

		if (host.session.did !== request.did) {
			throw new ProvisioningRefused(
				"identityMismatch",
				`those credentials authenticate ${host.session.did}, not ${request.did}`,
			);
		}

		const listings = await Promise.all(
			COMMUNITY_SPACE_TYPES.map((spaceType) =>
				host.pds.listSpaces(host.session, { spaceDid: request.did, spaceType }),
			),
		);

		const ours = new Set(Object.values(communitySpaces(request.did)));
		const existing = listings.flatMap((listing) => listing.spaces);

		if (existing.some((entry) => ours.has(entry.space))) {
			throw new ProvisioningRefused(
				"alreadyASpaceCommunity",
				`${request.did} already has community spaces, so it cannot be adopted again`,
			);
		}

		await remember();

		const seeded = await this.seed(host, request.did, request, report, 1);

		return { did: request.did, handle: host.session.handle, ...seeded };
	}

	private async seed(
		host: CommunityHost,
		community: string,
		request: {
			name: string;
			description?: string;
			creator: string;
			discoverable?: boolean;
			requiresApprovalToJoin?: boolean;
			overrideUserNameColors?: boolean;
		},
		report: (step: ProvisionStep, completed: number, community?: string) => void,
		completed: number,
	): Promise<Omit<ProvisionedCommunity, "did" | "handle">> {
		const spaces = communitySpaces(community);
		const discoverable = request.discoverable ?? false;

		report("creatingSpaces", completed, community);

		for (const spaceType of COMMUNITY_SPACE_TYPES) {
			await host.pds
				.createSpace(host.session, {
					spaceType,
					skey: SELF,
					...this.policiesFor(spaceType, discoverable),
				})
				.catch((error: unknown) => {
					if (!isSpaceAlreadyCreated(error)) throw error;
				});

			await this.deps.spaces.register({
				uri: spaceUri(community, spaceType, SELF),
				community,
				host: host.pds.service,
			});
		}

		report("writingProfile", completed + 1, community);

		await host.pds.putRecord(host.session, {
			space: spaces.profile,
			collection: COLLECTIONS.community,
			rkey: SELF,
			record: {
				$type: COLLECTIONS.community,
				name: request.name,
				managingApp: this.appviewDid,
				...(request.description ? { description: request.description } : {}),
			},
		});

		await writeHostRecord(host, this.appviewDid, this.now());

		report("creatingOwnerRole", completed + 2, community);

		const ownerRole = nextTid();

		await host.pds.putRecord(host.session, {
			space: spaces.members,
			collection: COLLECTIONS.role,
			rkey: ownerRole,
			record: {
				$type: COLLECTIONS.role,
				name: "Owner",
				permissions: [...PERMISSIONS],
				position: 1000,
				hoisted: true,
				protected: true,
			},
		});

		const memberRole = nextTid();

		await host.pds.putRecord(host.session, {
			space: spaces.members,
			collection: COLLECTIONS.role,
			rkey: memberRole,
			record: defaultRoleRecord(0),
		});

		await host.pds.putRecord(host.session, {
			space: spaces.members,
			collection: COLLECTIONS.member,
			rkey: request.creator,
			record: {
				$type: COLLECTIONS.member,
				subject: request.creator,
				roles: [ownerRole, memberRole],
				joinedAt: this.now().toISOString(),
			},
		});

		report("creatingStarterChannels", completed + 3, community);

		const channels = await this.seedLayout(host, community, spaces, {
			requiresApprovalToJoin: request.requiresApprovalToJoin ?? false,
			overrideUserNameColors: request.overrideUserNameColors ?? false,
		});

		report("done", TOTAL_STEPS, community);

		return { spaces, ownerRole, memberRole, channels };
	}

	private handleFor(): string {
		return `${generateHandlePrefix()}.${this.deps.handleDomain}`;
	}

	private async createAccount(
		admin: PdsAdmin,
		password: string,
		inviteCode: string | undefined,
	): Promise<{ account: Awaited<ReturnType<PdsAdmin["createAccount"]>>; handle: string }> {
		let taken: unknown;

		for (let attempt = 0; attempt < HANDLE_ATTEMPTS; attempt++) {
			const handle = this.handleFor();

			try {
				const account = await admin.createAccount({
					handle,
					email: `${handle.split(".")[0]}@${this.deps.emailDomain ?? this.deps.handleDomain}`,
					password,
					...(inviteCode ? { inviteCode } : {}),
				});

				return { account, handle };
			} catch (error) {
				if (!isHandleUnavailable(error)) throw error;

				taken = error;
			}
		}

		throw taken;
	}

	private async seedLayout(
		host: CommunityHost,
		community: string,
		spaces: CommunitySpaces,
		settings: { requiresApprovalToJoin: boolean; overrideUserNameColors: boolean },
	): Promise<{ text: string; voice: string }> {
		const text = await this.createChannel(host, community, {
			type: SPACE_TYPES.channelText,
			name: "general",
		});

		const voice = await this.createChannel(host, community, {
			type: SPACE_TYPES.channelVoice,
			name: "General",
		});

		const textCategory = nextTid();
		const voiceCategory = nextTid();

		await host.pds.putRecord(host.session, {
			space: spaces.configuration,
			collection: COLLECTIONS.category,
			rkey: textCategory,
			record: {
				$type: COLLECTIONS.category,
				name: "Text channels",
				channelOrder: [skeyOf(text)],
			},
		});

		await host.pds.putRecord(host.session, {
			space: spaces.configuration,
			collection: COLLECTIONS.category,
			rkey: voiceCategory,
			record: {
				$type: COLLECTIONS.category,
				name: "Voice channels",
				channelOrder: [skeyOf(voice)],
			},
		});

		await host.pds.putRecord(host.session, {
			space: spaces.configuration,
			collection: COLLECTIONS.communitySettings,
			rkey: SELF,
			record: {
				$type: COLLECTIONS.communitySettings,
				categoryOrder: [textCategory, voiceCategory],
				requiresApprovalToJoin: settings.requiresApprovalToJoin,
				linkEmbeds: true,
				...(settings.overrideUserNameColors ? { overrideUserNameColors: true } : {}),
			},
		});

		return { text, voice };
	}

	async createChannel(
		host: CommunityHost,
		community: string,
		channel: {
			type: string;
			name: string;
			description?: string;
			permissionOverrides?: PermissionOverride[];
		},
	): Promise<string> {
		const space = await this.createChannelSpace(host, community, channel.type);

		await host.pds.putRecord(host.session, {
			space,
			collection: COLLECTIONS.channel,
			rkey: SELF,
			record: {
				$type: COLLECTIONS.channel,
				name: channel.name,
				...(channel.description ? { description: channel.description } : {}),
				permissionOverrides: channel.permissionOverrides ?? [],
			},
		});

		return space;
	}

	async createChannelSpace(host: CommunityHost, community: string, type: string): Promise<string> {
		const skey = nextTid();
		const space = channelSpace(community, type as never, skey);

		await host.pds.createSpace(host.session, {
			spaceType: type,
			skey,
			policy: managedspacePolicy(this.deps.appviewService),
		});

		await this.deps.spaces.register({ uri: space, community, host: host.pds.service });

		return space;
	}

	async createThreadSpace(
		host: CommunityHost,
		community: string,
	): Promise<{ space: string; skey: string }> {
		const skey = nextTid();
		const space = threadSpace(community, skey);

		await host.pds.createSpace(host.session, {
			spaceType: SPACE_TYPES.channelThread,
			skey,
			policy: managedspacePolicy(this.deps.appviewService),
		});

		await this.deps.spaces.register({ uri: space, community, host: host.pds.service });

		return { space, skey };
	}

	async deleteChannel(host: CommunityHost, space: string): Promise<void> {
		await this.destroySpace(host, space);
	}

	async deleteThread(host: CommunityHost, space: string): Promise<void> {
		await this.destroySpace(host, space);
	}

	private async destroySpace(host: CommunityHost, space: string): Promise<void> {
		await host.pds.deleteSpace(host.session, space);
		await this.deps.spaces.forget(space);
	}

	async destroy(community: string, host: CommunityHost, spaces: readonly string[]): Promise<void> {
		for (const space of spaces) {
			await host.pds.deleteSpace(host.session, space).catch(() => undefined);
			await this.deps.spaces.forget(space);
		}

		if (this.deps.admin && host.pds.service === this.deps.pds.service) {
			await this.deps.admin.deleteAccount(community);
		}

		await this.deps.credentials.forget(community);
	}
}

const skeyOf = (space: string): string => {
	return space.split("/").pop() as string;
};
