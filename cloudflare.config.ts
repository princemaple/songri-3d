import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "songri-3d",
		compatibilityDate: "2026-03-12",
		workersDev: false,
		domains: [
			"3d.songri.com",
		],
	},
});
