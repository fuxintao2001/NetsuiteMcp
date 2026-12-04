import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Tool } from "@modelcontextprotocol/server";
import {
	CallOfficialArgsSchema,
	GetMetadataArgsSchema,
	GetRecordArgsSchema,
	RUN_SUITEQL_TOOL,
	RunSuiteQLArgsSchema,
	UploadFileArgsSchema,
} from "../../src/handlers/toolSchemas.js";
import {
	registerToolHandlers,
	type ToolHandlerDeps,
} from "../../src/handlers/tools.js";
import type { NetSuiteMCPTools } from "../../src/mcp/tools.js";
import type { OAuthManager } from "../../src/oauth/manager.js";

function createHandlerHarness(options: {
	accountId?: string | undefined;
	authenticated?: boolean;
	onHasValidSession?: () => void;
	onExecuteTool?: (
		name: string,
		params: Record<string, unknown>,
	) => unknown | Promise<unknown>;
}) {
	const requestHandlers = new Map<
		string,
		(req: { params: Record<string, unknown> }) => Promise<unknown>
	>();

	const fakeServer = {
		setRequestHandler: (
			method: string,
			handler: (req: { params: Record<string, unknown> }) => Promise<unknown>,
		) => {
			requestHandlers.set(method, handler);
		},
		notification: async () => {},
	};

	const oauthManager = {
		hasValidSession: async () => {
			options.onHasValidSession?.();
			return options.authenticated ?? false;
		},
		getAccountId: async () => options.accountId,
	} as unknown as OAuthManager;

	const mcpTools = {
		customRecordMappings: new Map<string, number>(),
		executeTool: async (
			name: string,
			params: Record<string, unknown> = {},
		) => options.onExecuteTool?.(name, params) ?? { data: [] },
		extractDataArray: () => [],
		fetchTools: async () => [],
		clearTableMetadataCache: async () => {},
	} as unknown as NetSuiteMCPTools;

	const deps: ToolHandlerDeps = {
		server: fakeServer as unknown as ToolHandlerDeps["server"],
		oauthManager,
		mcpTools,
		projectRoot: process.cwd(),
		handleAuthentication: async () => ({ content: [{ type: "text", text: "ok" }] }),
		handleLogout: async () => ({ content: [{ type: "text", text: "ok" }] }),
		handleCacheRefresh: async () => ({ content: [{ type: "text", text: "ok" }] }),
		resolveCustomRecordRectype: () => null,
	};

	registerToolHandlers(deps);
	return requestHandlers;
}

describe("Tool Schemas & Registry", () => {
	describe("Schemas", () => {
		it("RunSuiteQLArgsSchema supports pageSize, pageIndex, maxRows and removes customRecordMappings", () => {
			const parsed = RunSuiteQLArgsSchema.parse({
				sqlQuery: "SELECT id FROM customer",
				pageSize: 500,
				pageIndex: 2,
				maxRows: 300,
			}) as Record<string, unknown>;
			assert.strictEqual(parsed.pageSize, 500);
			assert.strictEqual(parsed.pageIndex, 2);
			assert.strictEqual(parsed.maxRows, 300);
			assert.strictEqual("customRecordMappings" in RunSuiteQLArgsSchema.shape, false);
			assert.ok(!RUN_SUITEQL_TOOL.description.includes("netsuite://"));
		});

		it("removes dead source/authId params and adds fields/keyword/maxRows", () => {
			assert.strictEqual("source" in GetMetadataArgsSchema.shape, false);
			assert.strictEqual("authId" in UploadFileArgsSchema.shape, false);
			assert.strictEqual("fields" in GetRecordArgsSchema.shape, true);
			assert.strictEqual("keyword" in CallOfficialArgsSchema.shape, true);
			assert.strictEqual("maxRows" in CallOfficialArgsSchema.shape, true);
		});
	});

	describe("tools/list environment & auth independence", () => {
		it("exposes Sandbox mutation tools when unauthenticated if NETSUITE_ACCOUNT_ID is Sandbox, without calling hasValidSession", async () => {
			const prevEnv = process.env.NETSUITE_ACCOUNT_ID;
			let hasValidSessionCalled = false;
			try {
				process.env.NETSUITE_ACCOUNT_ID = "5848789-sb1";
				const handlers = createHandlerHarness({
					accountId: undefined,
					authenticated: false,
					onHasValidSession: () => {
						hasValidSessionCalled = true;
					},
				});

				const listHandler = handlers.get("tools/list");
				assert.ok(listHandler);
				const res = (await listHandler({ params: {} })) as { tools: Tool[] };
				const names = res.tools.map((t) => t.name);

				assert.strictEqual(hasValidSessionCalled, false);
				assert.ok(names.includes("netsuite_create_record"));
				assert.ok(names.includes("netsuite_update_record"));
				assert.ok(
					res.tools[0]?.description?.includes("[Account: 5848789-sb1, Env: Sandbox]"),
				);
			} finally {
				if (prevEnv === undefined) {
					delete process.env.NETSUITE_ACCOUNT_ID;
				} else {
					process.env.NETSUITE_ACCOUNT_ID = prevEnv;
				}
			}
		});

		it("hides Sandbox mutation tools for Production accounts", async () => {
			const handlers = createHandlerHarness({
				accountId: "5848789",
				authenticated: true,
			});
			const listHandler = handlers.get("tools/list");
			assert.ok(listHandler);
			const res = (await listHandler({ params: {} })) as { tools: Tool[] };
			const names = res.tools.map((t) => t.name);

			assert.strictEqual(names.includes("netsuite_create_record"), false);
			assert.strictEqual(names.includes("netsuite_update_record"), false);
		});
	});

	describe("netsuite_run_suiteql parameter forwarding", () => {
		it("forwards pageSize & pageIndex to ns_runCustomSuiteQL and respects maxRows", async () => {
			let capturedParams: Record<string, unknown> | undefined;
			const rows = Array.from({ length: 150 }, (_, i) => ({
				id: i + 1,
				name: `Item ${i + 1}`,
			}));
			const handlers = createHandlerHarness({
				accountId: "9260916-sb1",
				authenticated: true,
				onExecuteTool: (_name, params) => {
					capturedParams = params;
					return { data: rows };
				},
			});

			const callHandler = handlers.get("tools/call");
			assert.ok(callHandler);
			const res = (await callHandler({
				params: {
					name: "netsuite_run_suiteql",
					arguments: {
						sqlQuery: "SELECT id, name FROM item",
						pageSize: 1000,
						pageIndex: 1,
						maxRows: 150,
					},
				},
			})) as { content: Array<{ type: string; text: string }> };

			assert.strictEqual(capturedParams?.pageSize, 1000);
			assert.strictEqual(capturedParams?.pageIndex, 1);
			const text = res.content[0]?.text ?? "";
			assert.ok(text.includes("Item 150"));
		});
	});
});
