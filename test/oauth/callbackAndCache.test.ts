import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { describe, it } from "node:test";
import {
	NoOpCacheProvider,
	TieredCacheProvider,
} from "../../src/cache/cacheProvider.js";
import { RedisCacheProvider } from "../../src/cache/redisCacheProvider.js";
import { CallbackServer } from "../../src/oauth/callbackServer.js";

function httpGet(url: string): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		http
			.get(url, (res) => {
				let body = "";
				res.on("data", (chunk) => {
					body += chunk;
				});
				res.on("end", () => {
					resolve({ status: res.statusCode ?? 0, body });
				});
			})
			.on("error", reject);
	});
}

describe("OAuth CallbackServer & Cache Resilience", () => {
	describe("CallbackServer", () => {
		it("invokes onListening only after socket is bound, preventing ECONNREFUSED race", async () => {
			const cbServer = new CallbackServer(0);
			let receivedCode = "";
			let callbackResponseStatus = 0;

			await cbServer.start(
				"state_123",
				async (code) => {
					receivedCode = code;
				},
				5000,
				async () => {
					const port = cbServer.getPort();
					const res = await httpGet(
						`http://127.0.0.1:${port}/callback?code=abc123&state=state_123`,
					);
					callbackResponseStatus = res.status;
				},
			);

			assert.strictEqual(receivedCode, "abc123");
			assert.strictEqual(callbackResponseStatus, 200);
		});

		it("rejects on EADDRINUSE without invoking onListening", async () => {
			const blocker = net.createServer();
			await new Promise<void>((resolve) => {
				blocker.listen(0, "127.0.0.1", () => resolve());
			});
			const occupiedPort = (blocker.address() as net.AddressInfo).port;
			let onListeningCalled = false;

			try {
				const cbServer = new CallbackServer(occupiedPort);
				await assert.rejects(
					() =>
						cbServer.start(
							"state_xyz",
							async () => {},
							5000,
							() => {
								onListeningCalled = true;
							},
						),
					/EADDRINUSE/,
				);
				assert.strictEqual(onListeningCalled, false);
			} finally {
				await new Promise<void>((resolve) => blocker.close(() => resolve()));
			}
		});
	});

	describe("RedisCacheProvider & TieredCacheProvider degradation", () => {
		it("cleans up client on failed connect() so getStats reports disconnected and no reconnect loop lingers", async () => {
			const blocker = net.createServer();
			await new Promise<void>((resolve) => {
				blocker.listen(0, "127.0.0.1", () => resolve());
			});
			const unusedPort = (blocker.address() as net.AddressInfo).port;
			await new Promise<void>((resolve) => blocker.close(() => resolve()));

			const provider = new RedisCacheProvider(`redis://127.0.0.1:${unusedPort}`);
			await assert.rejects(() => provider.connect());
			const stats = await provider.getStats();
			assert.strictEqual(stats.connected, false);
		});

		it("retains L1 LRU cache when wrapping NoOpCacheProvider", async () => {
			const tiered = new TieredCacheProvider(new NoOpCacheProvider());
			await tiered.set("9260916-sb1", "ns_getSuiteQLMetadata_customer", {
				ok: true,
			});
			const cached = await tiered.get<{ ok: boolean }>(
				"9260916-sb1",
				"ns_getSuiteQLMetadata_customer",
			);
			assert.deepStrictEqual(cached, { ok: true });

			await tiered.clearAccountCache("9260916-sb1");
			const afterClear = await tiered.get<{ ok: boolean }>(
				"9260916-sb1",
				"ns_getSuiteQLMetadata_customer",
			);
			assert.strictEqual(afterClear, null);
		});
	});
});
