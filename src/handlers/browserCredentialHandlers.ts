import type { CallToolResult } from "@modelcontextprotocol/server";
import {
	getCredential,
	listCredentials,
	maskSecret,
	normalizeAccountId,
	removeCredential,
	setCredential,
} from "../utils/browserCredentials.js";
import type { BrowserCredentialsArgs } from "./toolSchemas.js";
import { textResult } from "./types.js";

/**
 * netsuite_get_browser_credentials — Local gitignored NetSuite UI login credential store
 * for automated browser testing (Antigravity browser subagent).
 */
export async function handleBrowserCredentials(
	args: BrowserCredentialsArgs,
	projectRoot: string,
	defaultAccountId?: string,
): Promise<CallToolResult> {
	const action = args.action ?? "get";

	switch (action) {
		case "get": {
			const targetAccountId =
				args.accountId || defaultAccountId || process.env.NETSUITE_ACCOUNT_ID;
			if (!targetAccountId) {
				return textResult(
					"❌ Missing accountId. Provide 'accountId' (e.g. '5848789', '5848789_SB1', '9260916', '9260916-sb1') or configure NETSUITE_ACCOUNT_ID.",
					true,
				);
			}

			const entry = await getCredential(projectRoot, targetAccountId);
			if (!entry) {
				return textResult(
					`❌ No local browser credentials found for account '${targetAccountId}'. Use action='set' or 'npm run creds -- set <accountId> <email> <password>' to store them locally.`,
					true,
				);
			}

			return textResult(JSON.stringify(entry, null, 2));
		}

		case "list": {
			const entries = await listCredentials(projectRoot);
			const masked = entries.map((entry) => ({
				...entry,
				password: maskSecret(entry.password),
			}));
			return textResult(JSON.stringify(masked, null, 2));
		}

		case "set": {
			const targetAccountId =
				args.accountId || defaultAccountId || process.env.NETSUITE_ACCOUNT_ID;
			if (!targetAccountId || !args.email || !args.password) {
				return textResult(
					"❌ 'accountId', 'email', and 'password' are required for action='set'.",
					true,
				);
			}

			const entry = await setCredential(projectRoot, {
				accountId: targetAccountId,
				email: args.email,
				password: args.password,
				...(args.loginUrl ? { loginUrl: args.loginUrl } : {}),
			});
			return textResult(
				`✅ Saved local browser credentials for ${entry.accountId} (${entry.email}) -> ${entry.loginUrl}`,
			);
		}

		case "remove": {
			const targetAccountId = args.accountId;
			if (!targetAccountId) {
				return textResult(
					"❌ 'accountId' is required for action='remove'.",
					true,
				);
			}

			const removed = await removeCredential(projectRoot, targetAccountId);
			if (!removed) {
				return textResult(
					`❌ No local browser credentials found for account '${targetAccountId}'.`,
					true,
				);
			}
			return textResult(
				`✅ Removed local browser credentials for ${normalizeAccountId(targetAccountId)}.`,
			);
		}
	}
}
