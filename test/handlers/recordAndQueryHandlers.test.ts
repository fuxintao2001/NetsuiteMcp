import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleCallOfficial } from "../../src/handlers/officialHandlers.js";
import { handleGetScriptLogs } from "../../src/handlers/queryHandlers.js";
import {
	handleCreateRecord,
	handleGetMetadata,
	handleGetRecord,
	handleGetSystemNotes,
	handleUpdateRecord,
	resolveNaturalKeysBatch,
} from "../../src/handlers/recordHandlers.js";
import type { NetSuiteMCPTools } from "../../src/mcp/tools.js";
import type { OAuthManager } from "../../src/oauth/manager.js";
import { formatTableCatalogMarkdown } from "../../src/utils/metadata.js";
import { validateSuiteQL } from "../../src/utils/suiteqlGuard.js";

function createStubDeps(
	accountId: string,
	onExecuteTool: (
		toolName: string,
		params: Record<string, unknown>,
	) => unknown | Promise<unknown>,
	toolsList: unknown[] = [],
) {
	const executedCalls: Array<{
		toolName: string;
		params: Record<string, unknown>;
	}> = [];

	const mcpTools = {
		customRecordMappings: new Map<string, number>(),
		executeTool: async (
			toolName: string,
			params: Record<string, unknown> = {},
		) => {
			executedCalls.push({ toolName, params });
			return await onExecuteTool(toolName, params);
		},
		extractDataArray: (result: unknown) => {
			if (!result || typeof result !== "object") return [];
			const r = result as Record<string, unknown>;
			if (Array.isArray(r.data)) return r.data as Array<Record<string, unknown>>;
			return [];
		},
		fetchTools: async () => toolsList,
		clearTableMetadataCache: async () => {},
	} as unknown as NetSuiteMCPTools;

	const oauthManager = {
		getAccountId: async () => accountId,
	} as unknown as OAuthManager;

	const resolveRectype = () => null;

	return { mcpTools, oauthManager, resolveRectype, executedCalls };
}

describe("Record, Query, Metadata & Official Handlers", () => {
	describe("handleCreateRecord & handleUpdateRecord", () => {
		it("sends { recordType, data: JSON.stringify(payload) } to ns_createRecord in Sandbox", async () => {
			const { mcpTools, oauthManager, resolveRectype, executedCalls } =
				createStubDeps("9260916-sb1", () => ({ id: "4201" }));

			const res = await handleCreateRecord(
				{
					recordType: "customer",
					record: { companyname: "Acme", subsidiary: "1" },
				},
				mcpTools,
				oauthManager,
				resolveRectype,
			);

			assert.strictEqual(res.isError, undefined);
			const call = executedCalls[0];
			assert.strictEqual(call?.toolName, "ns_createRecord");
			assert.deepStrictEqual(call?.params, {
				recordType: "customer",
				data: JSON.stringify({ companyname: "Acme", subsidiary: "1" }),
			});
			const text =
				res.content[0]?.type === "text" ? res.content[0].text : "";
			assert.ok(text.includes("4201"));
			assert.ok(text.includes("9260916-sb1.app.netsuite.com"));
		});

		it("blocks handleCreateRecord in Production without calling executeTool", async () => {
			const { mcpTools, oauthManager, resolveRectype, executedCalls } =
				createStubDeps("9260916", () => ({ id: "1" }));

			const res = await handleCreateRecord(
				{ recordType: "customer", record: { companyname: "ProdTest" } },
				mcpTools,
				oauthManager,
				resolveRectype,
			);

			assert.strictEqual(res.isError, true);
			assert.strictEqual(executedCalls.length, 0);
			const text =
				res.content[0]?.type === "text" ? res.content[0].text : "";
			assert.ok(text.includes("[Production Safety Violation]"));
		});

		it("resolves natural key and sends { recordType, recordId, data } to ns_updateRecord", async () => {
			const { mcpTools, oauthManager, resolveRectype, executedCalls } =
				createStubDeps("9260916-sb1", (toolName) => {
					if (toolName === "ns_runCustomSuiteQL") {
						return {
							data: [{ id: "999", type: "SalesOrd", tranid: "SO-100" }],
						};
					}
					return { id: "999", success: true };
				});

			const res = await handleUpdateRecord(
				{
					recordType: "salesorder",
					id: "SO-100",
					record: { memo: "Updated" },
				},
				mcpTools,
				oauthManager,
				resolveRectype,
			);

			assert.strictEqual(res.isError, undefined);
			const updateCall = executedCalls.find(
				(c) => c.toolName === "ns_updateRecord",
			);
			assert.deepStrictEqual(updateCall?.params, {
				recordType: "salesorder",
				recordId: "999",
				data: JSON.stringify({ memo: "Updated" }),
			});
		});
	});

	describe("handleGetRecord & resolveNaturalKeysBatch", () => {
		it("forwards fields param, formats {id,refName} in sublists without [object Object], strips empty collections & 0-line sublists", async () => {
			const { mcpTools, oauthManager, resolveRectype, executedCalls } =
				createStubDeps("9260916-sb1", () => ({
					id: "9042635",
					tranId: "SO-VN-202612-000001",
					entity: { id: "68", refName: "IC1001" },
					shipAddress: "HK0\r\nHong Kong",
					custbody_empty_col: {
						count: 0,
						hasMore: false,
						items: [],
						offset: 0,
						totalResults: 0,
					},
					promotions: { items: [] },
					item: {
						items: [
							{
								line: 1,
								item: { id: "501", refName: "Widget A" },
								location: { id: "10", refName: "Main Warehouse" },
								quantity: 5,
							},
						],
					},
				}));

			const res = await handleGetRecord(
				{
					recordType: "salesorder",
					id: "9042635",
					includeSublists: true,
					linesMode: "all",
					format: "markdown",
					fields: ["tranId", "entity"],
				} as Parameters<typeof handleGetRecord>[0],
				mcpTools,
				oauthManager,
				resolveRectype,
			);

			const getCall = executedCalls[0];
			assert.strictEqual(getCall?.params.fields, "tranId,entity");

			const text =
				res.content[0]?.type === "text" ? res.content[0].text : "";
			assert.ok(text.includes("Widget A (501)"));
			assert.ok(text.includes("Main Warehouse (10)"));
			assert.ok(!text.includes("[object Object]"));
			assert.ok(!text.includes("\r"));
			assert.ok(!text.includes("custbody_empty_col"));
			assert.ok(!text.includes("Sublist: `promotions`"));
		});

		it("resolves natural keys for workorder, cashsale, vendorcredit, assemblybuild, inventoryadjustment, check", async () => {
			const capturedSql: string[] = [];
			const { mcpTools } = createStubDeps("9260916-sb1", (_tool, params) => {
				capturedSql.push(String(params.sqlQuery || ""));
				return {
					data: [{ id: "1001", type: "WorkOrd", tranid: "WO-001" }],
				};
			});

			for (const recType of [
				"workorder",
				"cashsale",
				"vendorcredit",
				"assemblybuild",
				"inventoryadjustment",
				"check",
			]) {
				const map = await resolveNaturalKeysBatch(
					recType,
					["WO-001"],
					mcpTools,
				);
				assert.strictEqual(
					map.get("WO-001")?.id,
					"1001",
					`Expected ${recType} to resolve`,
				);
			}
			assert.strictEqual(capturedSql.length, 6);
		});
	});

	describe("handleGetScriptLogs", () => {
		it("generates valid SuiteQL with lowercase aliases and renders script name/id properly", async () => {
			let executedSql = "";
			const { mcpTools } = createStubDeps("9260916-sb1", (_tool, params) => {
				executedSql = String(params.sqlQuery || "");
				return {
					data: [
						{
							date: "2026-12-03 23:31:56",
							type: "ERROR",
							title: "Boom",
							detail: "Failed line",
							script_script_id: "customscript_mr_inbound",
							script_name: "MR Inbound",
						},
					],
				};
			});

			const res = await handleGetScriptLogs(
				{ limit: 50, format: "markdown" },
				mcpTools,
			);

			assert.strictEqual(validateSuiteQL(executedSql).valid, true);
			assert.ok(executedSql.includes("AS script_script_id"));
			assert.ok(executedSql.includes("AS script_name"));

			const text =
				res.content[0]?.type === "text" ? res.content[0].text : "";
			assert.ok(text.includes("Latest Script: `customscript_mr_inbound`"));
			assert.ok(text.includes("| customscript_mr_inbound |"));
			assert.ok(!text.includes("Latest Script: `Unknown`"));
		});
	});

	describe("handleGetSystemNotes", () => {
		it("escapes pipes and newlines in oldvalue/newvalue cells", async () => {
			const { mcpTools } = createStubDeps("9260916-sb1", () => ({
				data: [
					{
						id: 1,
						date: "2026-12-03 10:00:00",
						field: "memo",
						oldvalue: "a|b\r\nc",
						newvalue: "x\ny|z",
						author_name: "Alice",
						role_name: "Admin",
					},
				],
			}));

			const res = await handleGetSystemNotes(
				{ recordType: "salesorder", recordId: "123", limit: 10 },
				mcpTools,
			);
			const text =
				res.content[0]?.type === "text" ? res.content[0].text : "";
			const dataRow = text
				.split("\n")
				.find((l) => l.startsWith("| 2026-12-03"));
			assert.ok(dataRow);
			assert.ok(dataRow.includes("a\\|b c"));
			assert.ok(dataRow.includes("x y\\|z"));
		});
	});

	describe("handleGetMetadata & formatTableCatalogMarkdown", () => {
		it("propagates embedded MCP errors and renders Join Target column", async () => {
			const { mcpTools: errTools } = createStubDeps("9260916-sb1", () => ({
				isError: true,
				content: [
					{ type: "text", text: JSON.stringify({ message: "No table" }) },
				],
			}));

			const errRes = await handleGetMetadata(
				{ table: "nonexistent" },
				errTools,
			);
			assert.strictEqual(errRes.isError, true);

			const catalogMd = formatTableCatalogMarkdown([
				{
					tableName: "customer",
					domain: "Entities",
					description: "Customer master",
					keyFields: ["id", "entityid"],
				},
			]);
			assert.ok(catalogMd.includes("netsuite_get_metadata"));
			assert.ok(!catalogMd.includes("ns_getSuiteQLMetadata"));
		});
	});

	describe("handleCallOfficial", () => {
		it("preserves nested ns_runReport output, filters ns_listAllReports by keyword before truncation, and escapes schema newlines", async () => {
			const longSummary = Array.from({ length: 25 }, (_, i) => ({
				[`Metric${i}`]: i + 1,
			}));
			const reportList = Array.from({ length: 140 }, (_, i) => ({
				id: i + 1,
				title: i === 130 ? "Inventory Back Order Report" : `Report ${i + 1}`,
			}));
			const officialTools = [
				{
					name: "ns_runReport",
					description: "Run report",
					inputSchema: {
						properties: {
							book: {
								type: "number",
								description: "Line 1\nLine 2 | pipe",
							},
						},
					},
				},
			];

			const { mcpTools } = createStubDeps(
				"9260916-sb1",
				(toolName) => {
					if (toolName === "ns_runReport") {
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify({
										reportData: { "0": { summaryLineValues: longSummary } },
										title: "Back Order",
									}),
								},
							],
						};
					}
					return {
						content: [{ type: "text", text: JSON.stringify(reportList) }],
					};
				},
				officialTools,
			);

			const reportRes = await handleCallOfficial(
				{
					action: "call",
					toolName: "ns_runReport",
					parameters: {},
					format: "markdown",
				},
				mcpTools,
				"9260916-sb1",
				true,
			);
			const reportText =
				reportRes.content[0]?.type === "text" ? reportRes.content[0].text : "";
			assert.ok(reportText.includes("Metric24"));
			assert.ok(!reportText.includes("..."));

			const listRes = await handleCallOfficial(
				{
					action: "call",
					toolName: "ns_listAllReports",
					parameters: {},
					format: "markdown",
					keyword: "Back Order",
				} as Parameters<typeof handleCallOfficial>[0],
				mcpTools,
				"9260916-sb1",
				true,
			);
			const listText =
				listRes.content[0]?.type === "text" ? listRes.content[0].text : "";
			assert.ok(listText.includes("Inventory Back Order Report"));

			const schemaRes = await handleCallOfficial(
				{
					action: "schema",
					toolName: "ns_runReport",
					parameters: {},
					format: "markdown",
				},
				mcpTools,
				"9260916-sb1",
				true,
			);
			const schemaText =
				schemaRes.content[0]?.type === "text" ? schemaRes.content[0].text : "";
			assert.ok(schemaText.includes("Line 1 Line 2 \\| pipe"));
		});
	});
});
