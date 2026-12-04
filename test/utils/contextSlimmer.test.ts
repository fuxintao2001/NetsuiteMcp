import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	cleanRecordPayload,
	formatMetadataToCompactMarkdown,
	formatOfficialToolOutput,
	formatRecordFieldValue,
	formatSuiteQLToCompactMarkdown,
	isEmptyNetSuiteCollection,
} from "../../src/utils/contextSlimmer.js";
import { assertNoMcpError } from "../../src/utils/errors.js";

describe("contextSlimmer & errors", () => {
	describe("formatRecordFieldValue", () => {
		it("formats { id, refName } as 'refName (id)'", () => {
			assert.strictEqual(
				formatRecordFieldValue({ id: "68", refName: "Acme Corp" }),
				"Acme Corp (68)",
			);
		});

		it("deduplicates when id equals refName", () => {
			assert.strictEqual(
				formatRecordFieldValue({ id: "B", refName: "B" }),
				"B",
			);
		});

		it("handles single id or single refName", () => {
			assert.strictEqual(formatRecordFieldValue({ id: "12" }), "12");
			assert.strictEqual(
				formatRecordFieldValue({ refName: "OnlyName" }),
				"OnlyName",
			);
		});

		it("serializes arbitrary nested objects and escapes pipes/newlines", () => {
			assert.strictEqual(
				formatRecordFieldValue({ a: 1, b: "x|y\r\nz" }),
				'{"a":1,"b":"x\\|y\\r\\nz"}',
			);
		});

		it("escapes pipes and collapses CR/LF in plain strings", () => {
			assert.strictEqual(
				formatRecordFieldValue("line1|col2\r\nline2\rline3"),
				"line1\\|col2 line2 line3",
			);
		});

		it("returns empty string for null or undefined", () => {
			assert.strictEqual(formatRecordFieldValue(null), "");
			assert.strictEqual(formatRecordFieldValue(undefined), "");
		});
	});

	describe("isEmptyNetSuiteCollection & cleanRecordPayload", () => {
		it("detects empty NetSuite REST collection and strips it in cleanRecordPayload", () => {
			const emptyCol = {
				count: 0,
				hasMore: false,
				items: [],
				offset: 0,
				totalResults: 0,
			};
			assert.strictEqual(isEmptyNetSuiteCollection(emptyCol), true);

			const cleaned = cleanRecordPayload({
				id: "100",
				custbody_empty: emptyCol,
				custbody_non_empty: {
					count: 1,
					hasMore: false,
					items: [{ id: "1" }],
				},
			}) as Record<string, unknown>;

			assert.strictEqual("custbody_empty" in cleaned, false);
			assert.strictEqual("custbody_non_empty" in cleaned, true);
		});

		it("returns false for non-empty collection", () => {
			assert.strictEqual(
				isEmptyNetSuiteCollection({
					count: 1,
					hasMore: false,
					items: [{ id: "1" }],
				}),
				false,
			);
		});
	});

	describe("formatMetadataToCompactMarkdown", () => {
		it("renders Join Target column from x-n:recordType, decodes HTML entities, and matches keyword on x-n:recordType", () => {
			const schema = {
				success: true,
				metadata: {
					properties: {
						id: {
							title: "Internal ID",
							type: "integer",
							description: "The internal ID.",
							nullable: true,
						},
						subsidiary: {
							title: "Subsidiary",
							type: "object",
							description:
								"Select &apos;sub&apos; &gt; &quot;entity&quot; &lt;info&gt; &amp; details for this customer record across all transactions and subsidiary-level reporting.",
							nullable: true,
							"x-n:joinable": true,
							"x-n:recordType": "Subsidiary",
						},
					},
				},
			};

			const md = formatMetadataToCompactMarkdown(schema);
			assert.ok(
				md.includes("| Field | Type | Join Target | Description | Nullable |"),
			);
			assert.ok(md.includes("`Subsidiary`"));
			assert.ok(md.includes("| id | integer | - |"));
			assert.ok(md.includes("'sub' > \"entity\" <info> & details"));
			assert.ok(!md.includes("&apos;"));

			const filtered = formatMetadataToCompactMarkdown(schema, "subsidiary");
			assert.ok(filtered.includes("subsidiary"));
			assert.ok(!filtered.includes("| id |"));
		});
	});

	describe("formatSuiteQLToCompactMarkdown", () => {
		it("respects custom maxRows and custom truncationHint", () => {
			const rows = Array.from({ length: 250 }, (_, i) => ({
				id: i + 1,
				name: `Row ${i + 1}`,
			}));

			const fullMd = formatSuiteQLToCompactMarkdown(rows, { maxRows: 300 });
			assert.ok(fullMd.includes("Row 250"));
			assert.ok(!fullMd.includes("truncated to top"));

			const cappedMd = formatSuiteQLToCompactMarkdown(rows, {
				maxRows: 120,
				truncationHint: "Use keyword to narrow results.",
			});
			assert.ok(cappedMd.includes("top 120 of 250 rows"));
			assert.ok(cappedMd.includes("Use keyword to narrow results."));
			assert.ok(!cappedMd.includes("Row 121"));
		});
	});

	describe("formatOfficialToolOutput", () => {
		it("preserves nested non-tabular ns_runReport output without 300-char truncation", () => {
			const longSummary = Array.from({ length: 30 }, (_, i) => ({
				[`Col${i}`]: i * 100,
			}));
			const reportPayload = {
				reportData: {
					"0": {
						label: "Item Type",
						summaryLineValues: longSummary,
					},
				},
				reportColumns: [{ id: "Date", label: "Date", path: "Date" }],
				currency: "$",
				title: "Inventory Back Order Report",
			};

			const output = formatOfficialToolOutput("ns_runReport", reportPayload, {
				format: "markdown",
			});

			assert.ok(output.includes("Col29"));
			assert.ok(output.includes("2900"));
			assert.ok(!output.includes("..."));
		});

		it("filters tabular array by keyword BEFORE applying maxRows truncation", () => {
			const reports = Array.from({ length: 150 }, (_, i) => ({
				id: i + 1,
				title: i === 139 ? "Profit and Loss Summary" : `Report ${i + 1}`,
			}));

			const output = formatOfficialToolOutput("ns_listAllReports", reports, {
				format: "markdown",
				keyword: "Profit",
			});

			assert.ok(output.includes("Profit and Loss Summary"));
			assert.ok(output.includes("140"));
		});

		it("applies keyword filtering in compact_json mode", () => {
			const reports = [
				{ id: 1, title: "Sales Summary" },
				{ id: 2, title: "Profit and Loss" },
			];

			const output = formatOfficialToolOutput("ns_listAllReports", reports, {
				format: "compact_json",
				keyword: "profit",
			});

			const parsed = JSON.parse(output) as Array<{ id: number; title: string }>;
			assert.strictEqual(parsed.length, 1);
			assert.strictEqual(parsed[0]?.id, 2);
		});
	});

	describe("assertNoMcpError", () => {
		it("throws when MCP wrapper has isError: true even if content JSON lacks error/success", () => {
			const wrapper = {
				isError: true,
				content: [
					{
						type: "text",
						text: JSON.stringify({ message: "Failed inside JSON" }),
					},
				],
			};

			assert.throws(() => assertNoMcpError(wrapper), /Failed inside JSON/);
		});
	});
});
