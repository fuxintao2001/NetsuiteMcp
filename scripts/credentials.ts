#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const CREDENTIALS_FILE = path.join(
	projectRoot,
	".netsuite-credentials.local.json",
);

interface CredentialEntry {
	accountId: string;
	email: string;
	password: string;
	loginUrl: string;
	updatedAt: string;
}

interface CredentialStore {
	version: 1;
	accounts: Record<string, CredentialEntry>;
}

function normalizeAccountId(accountId: string): string {
	return accountId.trim().toLowerCase().replace(/_/g, "-");
}

function defaultLoginUrl(normalizedAccountId: string): string {
	return `https://${normalizedAccountId}.app.netsuite.com`;
}

function maskSecret(secret: string): string {
	if (secret.length <= 4) {
		return "*".repeat(secret.length);
	}
	return `${secret.slice(0, 2)}${"*".repeat(secret.length - 4)}${secret.slice(-2)}`;
}

async function loadStore(): Promise<CredentialStore> {
	try {
		const raw = await fs.readFile(CREDENTIALS_FILE, "utf-8");
		const parsed = JSON.parse(raw) as Partial<CredentialStore>;
		if (
			parsed &&
			typeof parsed === "object" &&
			parsed.accounts &&
			typeof parsed.accounts === "object"
		) {
			return {
				version: 1,
				accounts: parsed.accounts,
			};
		}
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code !== "ENOENT") {
			throw err;
		}
	}
	return { version: 1, accounts: {} };
}

async function saveStore(store: CredentialStore): Promise<void> {
	const content = `${JSON.stringify(store, null, 2)}\n`;
	await fs.writeFile(CREDENTIALS_FILE, content, {
		encoding: "utf-8",
		mode: 0o600,
	});
	await fs.chmod(CREDENTIALS_FILE, 0o600);
}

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
Store file: ${CREDENTIALS_FILE} (gitignored, mode 0600)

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
	const normId = normalizeAccountId(rawAccountId);
	const customUrl = parseOption(args, "--url");
	const loginUrl = customUrl?.trim() || defaultLoginUrl(normId);

	const store = await loadStore();
	store.accounts[normId] = {
		accountId: normId,
		email: email.trim(),
		password,
		loginUrl,
		updatedAt: new Date().toISOString(),
	};

	await saveStore(store);
	console.log(
		`Saved credentials for ${normId} (${email.trim()}) -> ${loginUrl}`,
	);
}

async function handleGet(args: string[]): Promise<void> {
	const rawAccountId = args.find((arg) => !arg.startsWith("--"));
	if (!rawAccountId) {
		console.error("Usage: npm run creds -- get <accountId> [--json]");
		process.exitCode = 1;
		return;
	}

	const normId = normalizeAccountId(rawAccountId);
	const store = await loadStore();
	const entry = store.accounts[normId];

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
	const store = await loadStore();
	const entries = Object.values(store.accounts).sort((a, b) =>
		a.accountId.localeCompare(b.accountId),
	);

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

	const normId = normalizeAccountId(rawAccountId);
	const store = await loadStore();
	if (!store.accounts[normId]) {
		console.error(`No credentials found for account: ${rawAccountId}`);
		process.exitCode = 1;
		return;
	}

	delete store.accounts[normId];
	await saveStore(store);
	console.log(`Removed credentials for ${normId}`);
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
