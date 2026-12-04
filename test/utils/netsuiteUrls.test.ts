import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	generateNetSuiteScriptDeploymentUrl,
	generateNetSuiteScriptUrl,
	generateNetSuiteUrl,
} from "../../src/utils/netsuiteUrls.js";

describe("netsuiteUrls: Script & Script Deployment deep links", () => {
	it("generates scriptrecord.nl URL for scriptdeployment / deployment / scriptdeploy", () => {
		const expected =
			"https://9260916-sb1.app.netsuite.com/app/common/scripting/scriptrecord.nl?id=9486";
		assert.strictEqual(
			generateNetSuiteScriptDeploymentUrl("9260916_SB1", "9486"),
			expected,
		);
		assert.strictEqual(
			generateNetSuiteUrl("9260916_SB1", "scriptdeployment", 9486),
			expected,
		);
		assert.strictEqual(
			generateNetSuiteUrl("9260916_SB1", "deployment", "9486"),
			expected,
		);
		assert.strictEqual(
			generateNetSuiteUrl("9260916_SB1", "scriptdeploy", "9486"),
			expected,
		);
	});

	it("generates script.nl URL for script records", () => {
		const expected =
			"https://9260916-sb1.app.netsuite.com/app/common/scripting/script.nl?id=4774";
		assert.strictEqual(
			generateNetSuiteScriptUrl("9260916_SB1", 4774),
			expected,
		);
		assert.strictEqual(
			generateNetSuiteUrl("9260916_SB1", "script", "4774"),
			expected,
		);
	});
});
