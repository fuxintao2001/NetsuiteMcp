/**
 * Utility functions for slimming down response payloads and formatting NetSuite data
 * into compact, high-signal Markdown or JSON outputs.
 */

const COLLECTION_METADATA_KEYS = new Set([
	"items",
	"count",
	"hasMore",
	"offset",
	"totalResults",
	"links",
]);

/**
 * Sanitizes a single Markdown table cell by escaping pipes and collapsing CR/LF newlines.
 */
export function sanitizeMarkdownCell(text: string): string {
	return text
		.replace(/\|/g, "\\|")
		.replace(/[\r\n]+/g, " ")
		.trim();
}

/**
 * Decodes common HTML entities found in NetSuite Records Catalog descriptions.
 */
function decodeBasicHtmlEntities(text: string): string {
	return text
		.replace(/&apos;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&gt;/g, ">")
		.replace(/&lt;/g, "<")
		.replace(/&amp;/g, "&");
}

/**
 * Checks whether a value is an empty NetSuite REST collection wrapper
 * (e.g. `{ count: 0, hasMore: false, items: [], offset: 0, totalResults: 0 }`).
 */
export function isEmptyNetSuiteCollection(val: unknown): boolean {
	if (!val || typeof val !== "object" || Array.isArray(val)) {
		return false;
	}
	const obj = val as Record<string, unknown>;
	if (!Array.isArray(obj.items) || obj.items.length > 0) {
		return false;
	}
	if (obj.count === 0 || obj.totalResults === 0) {
		return true;
	}
	const keys = Object.keys(obj);
	return keys.length > 0 && keys.every((k) => COLLECTION_METADATA_KEYS.has(k));
}

/**
 * Formats a NetSuite field or sublist cell value for Markdown display.
 * Renders `{ id, refName }` reference objects as `refName (id)` instead of `[object Object]`.
 */
export function formatRecordFieldValue(value: unknown): string {
	if (value === null || value === undefined) {
		return "";
	}
	if (typeof value === "object" && !Array.isArray(value)) {
		const obj = value as Record<string, unknown>;
		const keys = Object.keys(obj).filter((k) => k !== "links");
		const hasRefShape =
			keys.length > 0 && keys.every((k) => k === "id" || k === "refName");

		if (hasRefShape) {
			const idStr =
				obj.id !== undefined && obj.id !== null ? String(obj.id).trim() : "";
			const refStr =
				obj.refName !== undefined && obj.refName !== null
					? String(obj.refName).trim()
					: "";
			if (refStr && idStr) {
				return sanitizeMarkdownCell(
					refStr === idStr ? refStr : `${refStr} (${idStr})`,
				);
			}
			return sanitizeMarkdownCell(refStr || idStr);
		}
		return sanitizeMarkdownCell(JSON.stringify(value));
	}
	if (Array.isArray(value)) {
		return sanitizeMarkdownCell(JSON.stringify(value));
	}
	return sanitizeMarkdownCell(String(value));
}

/**
 * Clean helper function to recursively remove nulls, undefineds, empty REST collections, and 'links' keys.
 */
function cleanRecordPayloadHelper(
	val: unknown,
	depth = 0,
	seen = new WeakSet<object>(),
): unknown {
	if (val === null || val === undefined || val === "" || depth > 20) {
		return undefined;
	}
	if (typeof val === "object" && val !== null) {
		if (seen.has(val)) return undefined;
		seen.add(val);
	}
	if (Array.isArray(val)) {
		const cleanedArr = val
			.map((item) => cleanRecordPayloadHelper(item, depth + 1, seen))
			.filter((item) => item !== undefined && item !== null && item !== "");
		return cleanedArr.length > 0 ? cleanedArr : undefined;
	}
	if (typeof val === "object" && val !== null) {
		if (isEmptyNetSuiteCollection(val)) {
			return undefined;
		}
		const cleaned: Record<string, unknown> = {};
		let hasKeys = false;
		const objVal = val as Record<string, unknown>;
		for (const key of Object.keys(objVal)) {
			if (key === "links") continue;
			const cleanedVal = cleanRecordPayloadHelper(objVal[key], depth + 1, seen);
			if (
				cleanedVal !== undefined &&
				cleanedVal !== null &&
				cleanedVal !== ""
			) {
				cleaned[key] = cleanedVal;
				hasKeys = true;
			}
		}
		return hasKeys ? cleaned : undefined;
	}
	return val;
}

/**
 * Recursively removes redundant fields (like 'links'), empty collections, and null/undefined values.
 * Always returns a fallback empty object/array if the root is completely stripped.
 */
export function cleanRecordPayload(val: unknown): unknown {
	const result = cleanRecordPayloadHelper(val);
	if (result === undefined) {
		return Array.isArray(val) ? [] : {};
	}
	return result;
}

/**
 * Formats JSON schema (from NetSuite record/SuiteQL metadata) into a compact Markdown table,
 * including `x-n:recordType` join targets.
 */
export function formatMetadataToCompactMarkdown(
	schema: unknown,
	keyword?: string,
): string {
	if (!schema || typeof schema !== "object") {
		return String(schema);
	}

	const schemaObj = schema as Record<string, unknown>;

	// Handle various formats of JSON Schema / responses
	let properties = schemaObj.properties as Record<string, unknown> | undefined;
	if (schemaObj.metadata && typeof schemaObj.metadata === "object") {
		properties = (schemaObj.metadata as Record<string, unknown>).properties as
			| Record<string, unknown>
			| undefined;
	}

	// Unwrap MCP response content wrapper if present
	if (Array.isArray(schemaObj.content)) {
		const first = schemaObj.content[0] as { text?: string } | undefined;
		if (first?.text && typeof first.text === "string") {
			try {
				const parsed = JSON.parse(first.text);
				return formatMetadataToCompactMarkdown(parsed, keyword);
			} catch {
				return first.text;
			}
		}
	}

	if (!properties || typeof properties !== "object") {
		if (schemaObj.success === true && schemaObj.metadata) {
			return formatMetadataToCompactMarkdown(schemaObj.metadata, keyword);
		}
		return typeof schema === "string"
			? schema
			: JSON.stringify(schema, null, 2);
	}

	let output =
		"| Field | Type | Join Target | Description | Nullable |\n|---|---|---|---|---|\n";
	const kwLower = keyword ? keyword.toLowerCase().trim() : "";

	for (const [key, value] of Object.entries(properties)) {
		if (!value || typeof value !== "object") continue;
		const valObj = value as Record<string, unknown>;
		const rawTitle =
			typeof valObj.title === "string"
				? decodeBasicHtmlEntities(valObj.title).trim()
				: "";
		const rawDesc =
			typeof valObj.description === "string"
				? decodeBasicHtmlEntities(valObj.description).trim()
				: "";
		const joinTarget =
			typeof valObj["x-n:recordType"] === "string"
				? valObj["x-n:recordType"].trim()
				: "";

		const fullDesc =
			rawTitle && rawDesc && rawDesc !== rawTitle
				? `${rawTitle} — ${rawDesc}`
				: rawDesc || rawTitle;

		if (kwLower.length > 0) {
			const keyMatch = key.toLowerCase().includes(kwLower);
			const descMatch = fullDesc.toLowerCase().includes(kwLower);
			const joinMatch = joinTarget.toLowerCase().includes(kwLower);
			if (!keyMatch && !descMatch && !joinMatch) {
				continue;
			}
		}

		let conciseDesc = sanitizeMarkdownCell(fullDesc);
		if (conciseDesc.length > 160) {
			conciseDesc = `${conciseDesc.slice(0, 157)}...`;
		}

		const innerProps = valObj.properties as Record<string, unknown> | undefined;
		const typeStr =
			valObj.type === "object" && innerProps
				? `object (${Object.keys(innerProps).join(", ")})`
				: String(valObj.type || "string");
		const nullable = valObj.nullable !== false ? "Yes" : "No";
		const safeKey = sanitizeMarkdownCell(key);
		const safeType = sanitizeMarkdownCell(typeStr);
		const joinCell = joinTarget
			? `\`${sanitizeMarkdownCell(joinTarget)}\``
			: "-";
		output += `| ${safeKey} | ${safeType} | ${joinCell} | ${conciseDesc} | ${nullable} |\n`;
	}
	return output;
}

export interface SuiteQLMarkdownOptions {
	maxRows?: number | undefined;
	truncationHint?: string | undefined;
}

/**
 * Formats SuiteQL query result rows into a compact Markdown table to drastically reduce token usage.
 */
export function formatSuiteQLToCompactMarkdown(
	result: unknown,
	options?: SuiteQLMarkdownOptions,
): string {
	if (!result) return "No results returned.";

	let dataRows: Array<Record<string, unknown>> = [];
	let totalResults: number | undefined;
	let hasMore: boolean | undefined;

	if (Array.isArray(result)) {
		dataRows = result as Array<Record<string, unknown>>;
	} else if (typeof result === "object" && result !== null) {
		const resObj = result as Record<string, unknown>;

		if (resObj.error || resObj.success === false) {
			return JSON.stringify(result, null, 2);
		}

		if (typeof resObj.hasMore === "boolean") {
			hasMore = resObj.hasMore;
		}

		if (Array.isArray(resObj.data)) {
			dataRows = resObj.data as Array<Record<string, unknown>>;
			totalResults =
				typeof resObj.totalResults === "number"
					? resObj.totalResults
					: undefined;
		} else if (Array.isArray(resObj.records)) {
			dataRows = resObj.records as Array<Record<string, unknown>>;
		} else if (Array.isArray(resObj.items)) {
			dataRows = resObj.items as Array<Record<string, unknown>>;
		} else if (Array.isArray(resObj.content)) {
			const first = resObj.content[0] as { text?: string } | undefined;
			if (first?.text && typeof first.text === "string") {
				try {
					const parsed = JSON.parse(first.text);
					return formatSuiteQLToCompactMarkdown(parsed, options);
				} catch {
					return first.text;
				}
			}
		} else {
			const keys = Object.keys(resObj).filter(
				(k) =>
					k !== "links" &&
					k !== "method" &&
					k !== "totalResults" &&
					k !== "numberOfPages" &&
					k !== "hasMore",
			);
			if (keys.length > 0) {
				dataRows = [resObj];
			}
		}
	} else if (typeof result === "string") {
		try {
			const parsed = JSON.parse(result);
			return formatSuiteQLToCompactMarkdown(parsed, options);
		} catch {
			return result;
		}
	}

	if (!dataRows || dataRows.length === 0) {
		return "No rows returned.";
	}

	const headers: string[] = [];
	const headerSet = new Set<string>();
	for (const row of dataRows) {
		if (typeof row === "object" && row !== null) {
			for (const key of Object.keys(row)) {
				if (key === "links") continue;
				if (!headerSet.has(key)) {
					headerSet.add(key);
					headers.push(key);
				}
			}
		}
	}

	if (headers.length === 0) {
		return "No rows returned.";
	}

	const maxDisplayRows = Math.min(Math.max(options?.maxRows ?? 100, 1), 1000);
	const totalInputRows = dataRows.length;
	let wasTruncated = false;
	if (dataRows.length > maxDisplayRows) {
		dataRows = dataRows.slice(0, maxDisplayRows);
		wasTruncated = true;
	}

	const truncationHint =
		options?.truncationHint ??
		"Use WHERE, ROWNUM, FETCH FIRST, or pageSize/pageIndex for complete results.";

	let output = "";
	if (wasTruncated) {
		output += `> ⚠️ **Notice**: Result truncated to top ${maxDisplayRows} of ${totalInputRows} rows. ${truncationHint}\n\n`;
	} else if (
		hasMore === true ||
		(dataRows.length === maxDisplayRows &&
			totalResults === undefined &&
			maxDisplayRows === 100)
	) {
		output += `> ℹ️ **Notice**: Query returned ${dataRows.length} rows (additional rows may exist). Use \`COUNT(*)\` or \`pageSize\`/\`pageIndex\` / \`maxRows\` to inspect more.\n\n`;
	}
	if (totalResults !== undefined && totalResults !== dataRows.length) {
		output += `*Total Results: ${totalResults} (Showing ${dataRows.length} rows)*\n\n`;
	}

	const escapedHeaders = headers.map((h) => sanitizeMarkdownCell(h));
	output += `| ${escapedHeaders.join(" | ")} |\n`;
	output += `| ${escapedHeaders.map(() => "---").join(" | ")} |\n`;

	for (const row of dataRows) {
		const rowValues = headers.map((header) => {
			const val = row[header];
			if (val === null || val === undefined || val === "") {
				return "-";
			}
			let formatted =
				typeof val === "object"
					? sanitizeMarkdownCell(JSON.stringify(val))
					: sanitizeMarkdownCell(String(val));
			if (formatted.length > 300) {
				formatted = `${formatted.slice(0, 297)}...`;
			}
			return formatted;
		});
		output += `| ${rowValues.join(" | ")} |\n`;
	}

	return output.trim();
}

/**
 * Extracts flat tabular rows ONLY when the payload is an array of plain objects
 * or an object wrapping `data`, `records`, or `items` as an array of plain objects.
 * Returns null for nested non-tabular structures (e.g. `ns_runReport`).
 */
export function extractTabularRows(
	data: unknown,
): Array<Record<string, unknown>> | null {
	const isRowArray = (arr: unknown): arr is Array<Record<string, unknown>> =>
		Array.isArray(arr) &&
		arr.every(
			(item) =>
				typeof item === "object" && item !== null && !Array.isArray(item),
		);

	if (isRowArray(data)) {
		return data;
	}
	if (data && typeof data === "object" && !Array.isArray(data)) {
		const obj = data as Record<string, unknown>;
		for (const key of ["data", "records", "items"]) {
			if (isRowArray(obj[key])) {
				return obj[key] as Array<Record<string, unknown>>;
			}
		}
	}
	return null;
}

export interface OfficialToolFormatOptions {
	format: "markdown" | "compact_json";
	keyword?: string | undefined;
	maxRows?: number | undefined;
}

/**
 * Formats official NetSuite MCP tool output cleanly:
 * - Tabular arrays support keyword filtering before maxRows truncation and render as Markdown tables.
 * - Nested non-tabular payloads (e.g. `ns_runReport`) preserve their full cleaned JSON structure.
 */
export function formatOfficialToolOutput(
	toolName: string,
	parsedData: unknown,
	options: OfficialToolFormatOptions,
): string {
	const tabularRows = extractTabularRows(parsedData);
	const kwLower = options.keyword ? options.keyword.toLowerCase().trim() : "";

	if (tabularRows !== null) {
		const filteredRows = kwLower
			? tabularRows.filter((row) =>
					Object.values(row).some((val) => {
						if (val === null || val === undefined) return false;
						const str =
							typeof val === "object" ? JSON.stringify(val) : String(val);
						return str.toLowerCase().includes(kwLower);
					}),
				)
			: tabularRows;

		if (options.format === "compact_json") {
			return JSON.stringify(cleanRecordPayload(filteredRows));
		}

		if (filteredRows.length === 0) {
			const detail = kwLower
				? `No rows matched keyword "${options.keyword}" (scanned ${tabularRows.length} total rows).`
				: "No rows returned.";
			return `## 🏛️ Official Tool: \`${toolName}\`\n\n${detail}`;
		}

		const tableMd = formatSuiteQLToCompactMarkdown(filteredRows, {
			maxRows: options.maxRows,
			truncationHint:
				"Pass 'keyword' to filter rows or increase 'maxRows' (up to 1000).",
		});
		const filterBanner = kwLower
			? `*Filtered ${filteredRows.length} matching row(s) of ${tabularRows.length} total for keyword "${options.keyword}"*\n\n`
			: "";
		return `## 🏛️ Official Tool: \`${toolName}\`\n\n${filterBanner}${tableMd}`.trim();
	}

	if (options.format === "compact_json") {
		return JSON.stringify(cleanRecordPayload(parsedData));
	}

	if (typeof parsedData === "string") {
		return `## 🏛️ Official Tool: \`${toolName}\`\n\n${parsedData}`.trim();
	}

	const cleanedJson = JSON.stringify(cleanRecordPayload(parsedData), null, 2);
	return `## 🏛️ Official Tool: \`${toolName}\`\n\n\`\`\`json\n${cleanedJson}\n\`\`\``;
}
