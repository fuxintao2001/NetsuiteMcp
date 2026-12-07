import fs from "node:fs/promises";
import path from "node:path";

export interface CredentialEntry {
	accountId: string;
	email: string;
	password: string;
	loginUrl: string;
	updatedAt: string;
}

export interface CredentialStore {
	version: 1;
	accounts: Record<string, CredentialEntry>;
}

export function normalizeAccountId(accountId: string): string {
	return accountId.trim().toLowerCase().replace(/_/g, "-");
}

export function defaultLoginUrl(normalizedAccountId: string): string {
	return `https://${normalizedAccountId}.app.netsuite.com`;
}

export function maskSecret(secret: string): string {
	if (secret.length <= 4) {
		return "*".repeat(secret.length);
	}
	return `${secret.slice(0, 2)}${"*".repeat(secret.length - 4)}${secret.slice(-2)}`;
}

export function getCredentialsFilePath(projectRoot: string): string {
	return path.join(projectRoot, ".netsuite-credentials.local.json");
}

export async function loadCredentialStore(
	projectRoot: string,
): Promise<CredentialStore> {
	const filePath = getCredentialsFilePath(projectRoot);
	try {
		const raw = await fs.readFile(filePath, "utf-8");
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

export async function saveCredentialStore(
	projectRoot: string,
	store: CredentialStore,
): Promise<void> {
	const filePath = getCredentialsFilePath(projectRoot);
	const content = `${JSON.stringify(store, null, 2)}\n`;
	await fs.writeFile(filePath, content, {
		encoding: "utf-8",
		mode: 0o600,
	});
	await fs.chmod(filePath, 0o600);
}

export async function getCredential(
	projectRoot: string,
	accountId: string,
): Promise<CredentialEntry | undefined> {
	const normId = normalizeAccountId(accountId);
	const store = await loadCredentialStore(projectRoot);
	return store.accounts[normId];
}

export async function listCredentials(
	projectRoot: string,
): Promise<CredentialEntry[]> {
	const store = await loadCredentialStore(projectRoot);
	return Object.values(store.accounts).sort((a, b) =>
		a.accountId.localeCompare(b.accountId),
	);
}

export async function setCredential(
	projectRoot: string,
	input: {
		accountId: string;
		email: string;
		password: string;
		loginUrl?: string;
	},
): Promise<CredentialEntry> {
	const normId = normalizeAccountId(input.accountId);
	const loginUrl = input.loginUrl?.trim() || defaultLoginUrl(normId);
	const store = await loadCredentialStore(projectRoot);
	const entry: CredentialEntry = {
		accountId: normId,
		email: input.email.trim(),
		password: input.password,
		loginUrl,
		updatedAt: new Date().toISOString(),
	};
	store.accounts[normId] = entry;
	await saveCredentialStore(projectRoot, store);
	return entry;
}

export async function removeCredential(
	projectRoot: string,
	accountId: string,
): Promise<boolean> {
	const normId = normalizeAccountId(accountId);
	const store = await loadCredentialStore(projectRoot);
	if (!store.accounts[normId]) {
		return false;
	}
	delete store.accounts[normId];
	await saveCredentialStore(projectRoot, store);
	return true;
}
