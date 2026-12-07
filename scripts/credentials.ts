#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	getCredential,
	getCredentialsFilePath,
	listCredentials,
	maskSecret,
	normalizeAccountId,
	removeCredential,
	setCredential,
} from "../src/utils/browserCredentials.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

function parseOption(args: string[], flag: string): string | undefined {
	const idx = args.indexOf(flag);
	if (idx === -1 || idx + 1 >= args.length) {
		return undefined;
	}
	return args[idx + 1];
}

function hasFlag(args: string[], flag: string): boolean {
	return args.includes(flag);
}

function printUsage(): void {
	console.log(`NetSuite Local Browser Credentials Tool
Store file: ${getCredentialsFilePath(projectRoot)} (gitignored, mode 0600)

Usage:
  npm run creds -- set <accountId> <email> <password> [--url <loginUrl>]
  npm run creds -- get <accountId> [--json]
  npm run creds -- list [--show-password] [--json]
  npm run creds -- remove <accountId>
  npm run creds -- help`);
}

async function handleSet(args: string[]): Promise<void> {
	const positional = args.filter((arg, idx) => {
		if (arg === "--url") return false;
		if (idx > 0 && args[idx - 1] === "--url") return false;
		return true;
	});

	if (positional.length < 3) {
		console.error(
			"Usage: npm run creds -- set <accountId> <email> <password> [--url <loginUrl>]",
		);
		process.exitCode = 1;
		return;
	}

	const [rawAccountId, email, password] = positional;
	const customUrl = parseOption(args, "--url");
	const entry = await setCredential(projectRoot, {
		accountId: rawAccountId,
		email,
		password,
		...(customUrl ? { loginUrl: customUrl } : {}),
	});
	console.log(
		`Saved credentials for ${entry.accountId} (${entry.email}) -> ${entry.loginUrl}`,
	);
}

async function handleGet(args: string[]): Promise<void> {
	const rawAccountId = args.find((arg) => !arg.startsWith("--"));
	if (!rawAccountId) {
		console.error("Usage: npm run creds -- get <accountId> [--json]");
		process.exitCode = 1;
		return;
	}

	const entry = await getCredential(projectRoot, rawAccountId);
	if (!entry) {
		console.error(`No credentials found for account: ${rawAccountId}`);
		process.exitCode = 1;
		return;
	}

	if (hasFlag(args, "--json")) {
		console.log(JSON.stringify(entry, null, 2));
		return;
	}

	console.log(`Account:  ${entry.accountId}`);
	console.log(`LoginURL: ${entry.loginUrl}`);
	console.log(`Email:    ${entry.email}`);
	console.log(`Password: ${entry.password}`);
}

async function handleList(args: string[]): Promise<void> {
	const showPassword = hasFlag(args, "--show-password");
	const asJson = hasFlag(args, "--json");
	const entries = await listCredentials(projectRoot);

	if (asJson) {
		const output = entries.map((entry) => ({
			...entry,
			password: showPassword ? entry.password : maskSecret(entry.password),
		}));
		console.log(JSON.stringify(output, null, 2));
		return;
	}

	if (entries.length === 0) {
		console.log("No local NetSuite credentials stored.");
		return;
	}

	for (const entry of entries) {
		const secret = showPassword ? entry.password : maskSecret(entry.password);
		console.log(
			`${entry.accountId} | ${entry.email} | ${secret} | ${entry.loginUrl}`,
		);
	}
}

async function handleRemove(args: string[]): Promise<void> {
	const rawAccountId = args[0];
	if (!rawAccountId) {
		console.error("Usage: npm run creds -- remove <accountId>");
		process.exitCode = 1;
		return;
	}

	const removed = await removeCredential(projectRoot, rawAccountId);
	if (!removed) {
		console.error(`No credentials found for account: ${rawAccountId}`);
		process.exitCode = 1;
		return;
	}

	console.log(`Removed credentials for ${normalizeAccountId(rawAccountId)}`);
}

async function main(): Promise<void> {
	const [command, ...rest] = process.argv.slice(2);

	switch (command) {
		case "set":
			await handleSet(rest);
			break;
		case "get":
			await handleGet(rest);
			break;
		case "list":
			await handleList(rest);
			break;
		case "remove":
			await handleRemove(rest);
			break;
		case "help":
		case "--help":
		case "-h":
		case undefined:
			printUsage();
			break;
		default:
			console.error(`Unknown command: ${command}`);
			printUsage();
			process.exitCode = 1;
	}
}

main().catch((err: unknown) => {
	const message = err instanceof Error ? err.message : String(err);
	console.error(`Error: ${message}`);
	process.exitCode = 1;
});
