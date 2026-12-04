import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { handleUploadFile } from "../../src/handlers/uploadHandlers.js";
import type { OAuthManager } from "../../src/oauth/manager.js";
import {
	parseManageAuthListOutput,
	SuiteCloudRunnerService,
} from "../../src/utils/suitecloudRunner.js";

function createTempSdfProject(defaultAuthId?: string): {
	projectRoot: string;
	scriptPath: string;
	cleanup: () => void;
} {
	const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ns-sdf-test-"));
	const scriptDir = path.join(projectRoot, "src", "FileCabinet", "SuiteScripts");
	fs.mkdirSync(scriptDir, { recursive: true });
	const scriptPath = path.join(scriptDir, "test_ue.js");
	fs.writeFileSync(
		scriptPath,
		`/**
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 */
define([], () => ({ beforeLoad() {} }));
`,
		"utf-8",
	);
	const projectJson = defaultAuthId ? { defaultAuthId } : {};
	fs.writeFileSync(
		path.join(projectRoot, "project.json"),
		JSON.stringify(projectJson, null, 2),
		"utf-8",
	);
	return {
		projectRoot,
		scriptPath,
		cleanup: () => fs.rmSync(projectRoot, { recursive: true, force: true }),
	};
}

describe("SuiteCloud Runner & Upload Handler", () => {
	describe("parseManageAuthListOutput", () => {
		it("strips spinner CR fragments and extracts account IDs and sandbox flags accurately", () => {
			const rawStdout =
				"| Loading...\r/ Loading...\r- Loading...\r5848789-Adm-Prod | Administrator @ NVC International \n" +
				"5848789_SB1-Adm-Sand | Administrator @ NVC International | 5848789-sb1.app.netsuite.com\n" +
				"9260916-Adm-Prod | Administrator @ ELEC-TECH \n" +
				"9260916_SB1-Adm-Sand | Administrator @ ELEC-TECH | 9260916-sb1.app.netsuite.com\n";

			const parsed = parseManageAuthListOutput(rawStdout);
			assert.strictEqual(parsed.length, 4);

			assert.deepStrictEqual(parsed[0], {
				authId: "5848789-Adm-Prod",
				account: "5848789",
				role: "Administrator @ NVC International",
				domain: undefined,
				isSandbox: false,
			});
			assert.deepStrictEqual(parsed[1], {
				authId: "5848789_SB1-Adm-Sand",
				account: "5848789-sb1",
				role: "Administrator @ NVC International",
				domain: "5848789-sb1.app.netsuite.com",
				isSandbox: true,
			});
			assert.strictEqual(parsed[2]?.account, "9260916");
			assert.strictEqual(parsed[2]?.isSandbox, false);
			assert.strictEqual(parsed[3]?.account, "9260916-sb1");
			assert.strictEqual(parsed[3]?.isSandbox, true);
		});
	});

	describe("findSdfProjectRoot", () => {
		it("falls through to NETSUITE_SDF_PROJECT_PATH when startDir has no SDF markers", () => {
			const { projectRoot, cleanup } = createTempSdfProject("9260916_SB1-Adm-Sand");
			const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-empty-"));
			const prevEnv = process.env.NETSUITE_SDF_PROJECT_PATH;
			try {
				process.env.NETSUITE_SDF_PROJECT_PATH = projectRoot;
				const svc = new SuiteCloudRunnerService();
				const found = svc.findSdfProjectRoot(emptyDir, "9260916-sb1");
				assert.strictEqual(found, path.resolve(projectRoot));
			} finally {
				if (prevEnv === undefined) {
					delete process.env.NETSUITE_SDF_PROJECT_PATH;
				} else {
					process.env.NETSUITE_SDF_PROJECT_PATH = prevEnv;
				}
				cleanup();
				fs.rmSync(emptyDir, { recursive: true, force: true });
			}
		});
	});

	describe("handleUploadFile security & auth verification", () => {
		const stubAuthList = [
			{
				authId: "5848789-Adm-Prod",
				account: "5848789",
				role: "Administrator",
				isSandbox: false,
			},
			{
				authId: "5848789_SB1-Adm-Sand",
				account: "5848789-sb1",
				role: "Administrator",
				domain: "5848789-sb1.app.netsuite.com",
				isSandbox: true,
			},
			{
				authId: "9260916_SB1-Adm-Sand",
				account: "9260916-sb1",
				role: "Administrator",
				domain: "9260916-sb1.app.netsuite.com",
				isSandbox: true,
			},
		];

		it("HARD BLOCKS when MCP session is Sandbox but project.json defaultAuthId points to Production", async () => {
			const { projectRoot, scriptPath, cleanup } =
				createTempSdfProject("5848789-Adm-Prod");
			let uploadInvoked = false;

			const runner = new SuiteCloudRunnerService();
			runner.getAvailableAuthIds = async () => stubAuthList;
			runner.executeUpload = async () => {
				uploadInvoked = true;
				return { success: true, stdout: "", stderr: "", executionTimeMs: 1 };
			};

			const oauthManager = {
				getAccountId: async () => "5848789-sb1",
			} as unknown as OAuthManager;

			try {
				const res = await handleUploadFile(
					{
						paths: scriptPath,
						dryRun: false,
						skipValidation: false,
						allowProduction: false,
					},
					oauthManager,
					projectRoot,
					undefined,
					runner,
				);

				assert.strictEqual(res.isError, true);
				assert.strictEqual(uploadInvoked, false);
				const text =
					res.content[0]?.type === "text" ? res.content[0].text : "";
				assert.ok(text.includes("5848789-Adm-Prod"));
				assert.ok(text.includes("5848789_SB1-Adm-Sand"));
			} finally {
				cleanup();
			}
		});

		it("HARD BLOCKS when project.json is missing defaultAuthId", async () => {
			const { projectRoot, scriptPath, cleanup } = createTempSdfProject(undefined);
			const runner = new SuiteCloudRunnerService();
			runner.getAvailableAuthIds = async () => stubAuthList;

			const oauthManager = {
				getAccountId: async () => "9260916-sb1",
			} as unknown as OAuthManager;

			try {
				const res = await handleUploadFile(
					{
						paths: scriptPath,
						dryRun: true,
						skipValidation: false,
						allowProduction: false,
					},
					oauthManager,
					projectRoot,
					undefined,
					runner,
				);

				assert.strictEqual(res.isError, true);
				const text =
					res.content[0]?.type === "text" ? res.content[0].text : "";
				assert.ok(text.includes("defaultAuthId"));
			} finally {
				cleanup();
			}
		});

		it("HARD BLOCKS Production upload unless allowProduction is true", async () => {
			const { projectRoot, scriptPath, cleanup } =
				createTempSdfProject("5848789-Adm-Prod");
			const runner = new SuiteCloudRunnerService();
			runner.getAvailableAuthIds = async () => stubAuthList;

			const oauthManager = {
				getAccountId: async () => "5848789",
			} as unknown as OAuthManager;

			try {
				const res = await handleUploadFile(
					{
						paths: scriptPath,
						dryRun: false,
						skipValidation: false,
						allowProduction: false,
					},
					oauthManager,
					projectRoot,
					undefined,
					runner,
				);

				assert.strictEqual(res.isError, true);
				const text =
					res.content[0]?.type === "text" ? res.content[0].text : "";
				assert.ok(text.includes("allowProduction: true"));
			} finally {
				cleanup();
			}
		});

		it("succeeds on valid Sandbox dry-run and displays actual defaultAuthId", async () => {
			const { projectRoot, scriptPath, cleanup } = createTempSdfProject(
				"9260916_SB1-Adm-Sand",
			);
			const runner = new SuiteCloudRunnerService();
			runner.getAvailableAuthIds = async () => stubAuthList;

			const oauthManager = {
				getAccountId: async () => "9260916-sb1",
			} as unknown as OAuthManager;

			try {
				const res = await handleUploadFile(
					{
						paths: scriptPath,
						dryRun: true,
						skipValidation: false,
						allowProduction: false,
					},
					oauthManager,
					projectRoot,
					undefined,
					runner,
				);

				assert.strictEqual(res.isError, undefined);
				const text =
					res.content[0]?.type === "text" ? res.content[0].text : "";
				assert.ok(text.includes("9260916_SB1-Adm-Sand"));
			} finally {
				cleanup();
			}
		});
	});
});
