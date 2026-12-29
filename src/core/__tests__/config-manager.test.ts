import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the siyuan-api wrappers so applyProfile runs without a real kernel.
// We re-export the real `findMissingAppearanceAssets` /
// `formatMissingAppearanceAssetsMessage` so the pre-flight code path under
// test exercises the production helper, not a mocked stub.
const apiMocks = vi.hoisted(() => ({
    getConf: vi.fn(),
    getFile: vi.fn(),
    putFile: vi.fn(),
    readDir: vi.fn(),
    removeFile: vi.fn(),
    setConfModule: vi.fn(),
    setEntryVisibility: vi.fn(),
    performSync: vi.fn(),
    getLocalStorage: vi.fn(),
}));

vi.mock("../siyuan-api", async () => {
    const actual: any = await vi.importActual("../siyuan-api");
    return {
        ...apiMocks,
        findMissingAppearanceAssets: actual.findMissingAppearanceAssets,
        formatMissingAppearanceAssetsMessage: actual.formatMissingAppearanceAssetsMessage,
    };
});

vi.mock("siyuan", () => ({
    Constants: { SIYUAN_VERSION: "3.0.0" },
    fetchPost: vi.fn(),
}));

import { ConfigManager } from "../config-manager";

beforeEach(() => {
    Object.values(apiMocks).forEach((m) => m.mockReset());
    apiMocks.readDir.mockResolvedValue([]);
    apiMocks.performSync.mockResolvedValue(undefined);
});

function installManagerWithProfile(profile: any) {
    apiMocks.getFile.mockImplementation(async (path: string) => {
        if (path.endsWith(`${profile.id}.json`)) return profile;
        return null;
    });
    return new ConfigManager();
}

describe("ConfigManager.applyProfile — appearance pre-flight", () => {
    const localAppearance = {
        themeLight: "daylight",
        themeDark: "midnight",
        icon: "material",
        lightThemes: [{ name: "daylight", label: "daylight (Built-in)" }],
        darkThemes: [{ name: "midnight", label: "midnight (Built-in)" }],
        icons: [{ name: "material", label: "material (Built-in)" }],
    };

    it("rejects before POSTing when a requested theme is not installed locally", async () => {
        const profile = {
            id: "p1",
            meta: { id: "p1", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "", description: "" },
            conf: {
                appearance: {
                    themeLight: "Savor",
                    themeDark: "Savor",
                    icon: "material",
                    // Source-device labels travel with the profile so the
                    // pre-flight error surfaces them to the user.
                    lightThemes: [{ name: "Savor", label: "流畅 (Savor)" }],
                    darkThemes: [{ name: "Savor", label: "流畅 (Savor)" }],
                    icons: [{ name: "material", label: "material (Built-in)" }],
                },
            },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({ conf: { appearance: localAppearance } });

        await expect(mgr.applyProfile("p1", ["appearance" as any])).rejects.toThrow(/流畅 \(Savor\)/);

        // Crucially: the pre-flight short-circuits the POST entirely so the
        // kernel never gets a chance to silently revert (and on HarmonyOS,
        // never gets a chance to reload the page on us).
        expect(apiMocks.setConfModule).not.toHaveBeenCalled();
    });

    it("applies normally when every requested theme/icon is installed locally", async () => {
        const profile = {
            id: "p2",
            meta: { id: "p2", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "", description: "" },
            conf: {
                appearance: {
                    themeLight: "daylight",
                    themeDark: "midnight",
                    icon: "material",
                },
            },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({ conf: { appearance: localAppearance } });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        await expect(mgr.applyProfile("p2", ["appearance" as any])).resolves.toMatchObject({ applied: ["appearance"], migrated: [], skipped: [] });
        expect(apiMocks.setConfModule).toHaveBeenCalledTimes(1);
        expect(apiMocks.setConfModule).toHaveBeenCalledWith(
            "appearance",
            expect.objectContaining({ themeLight: "daylight", themeDark: "midnight", icon: "material" }),
        );
    });

    it("does not pre-flight non-appearance modules (no false positives)", async () => {
        const profile = {
            id: "p3",
            meta: { id: "p3", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "", description: "" },
            conf: { editor: { fontSize: 18 } },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({ conf: { editor: { fontSize: 16 } } });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        await expect(mgr.applyProfile("p3", ["editor" as any])).resolves.toMatchObject({ applied: ["editor"], migrated: [], skipped: [] });
        expect(apiMocks.setConfModule).toHaveBeenCalledWith("editor", expect.objectContaining({ fontSize: 18 }));
    });
});

describe("ConfigManager — ai module cross-version migration", () => {
    it("migrates a legacy (≤3.6) profile into the modern shape on a ≥3.8 device", async () => {
        const profile = {
            id: "a1",
            meta: { id: "a1", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.6.5", description: "" },
            conf: {
                ai: {
                    openAI: {
                        apiKey: "sk-legacy", apiBaseURL: "https://api.openai.com/v1", apiTimeout: 60,
                        apiModel: "gpt-4o", apiTemperature: 0.7, apiMaxTokens: 4096,
                    },
                },
            },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({
            conf: { ai: { providers: [], mcp: { servers: [{ name: "fs" }] } } },
        });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        await expect(mgr.applyProfile("a1", ["ai" as any])).resolves.toMatchObject({ applied: ["ai"], migrated: [{ module: "ai", direction: "toNewer" }], skipped: [] });
        const applied = apiMocks.setConfModule.mock.calls[0][1];
        expect(applied.providers).toHaveLength(1);
        expect(applied.providers[0]).toMatchObject({
            apiKey: "sk-legacy",
            baseURL: "https://api.openai.com/v1",
            models: [{ name: "gpt-4o", enabled: true }],
        });
        expect(applied.agent.modelId).toBe("gpt-4o");
        // Local-only sections survive the apply
        expect(applied.mcp).toEqual({ servers: [{ name: "fs" }] });
    });

    it("migrates a modern (≥3.8) profile into the legacy shape on a ≤3.6 device", async () => {
        const profile = {
            id: "a2",
            meta: { id: "a2", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.8.1", description: "" },
            conf: {
                ai: {
                    providers: [{
                        enabled: true, apiKey: "sk-modern", baseURL: "https://api.deepseek.com/v1", requestTimeout: 45,
                        models: [{ name: "deepseek-chat", enabled: true }],
                    }],
                    editing: { temperature: 0.5, maxCompletionTokens: 2048 },
                },
            },
        };
        const mgr = installManagerWithProfile(profile);
        // Local 3.6 device: openAI shape, and its apiKey must be preserved by
        // the default skip key (ai.openAI.apiKey).
        apiMocks.getConf.mockResolvedValue({
            conf: { ai: { openAI: { apiKey: "local-36-key", apiModel: "gpt-3.5" } } },
        });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        await expect(mgr.applyProfile("a2", ["ai" as any])).resolves.toMatchObject({ applied: ["ai"], migrated: [{ module: "ai", direction: "toOlder" }], skipped: [] });
        const applied = apiMocks.setConfModule.mock.calls[0][1];
        expect(applied.openAI).toMatchObject({
            apiBaseURL: "https://api.deepseek.com/v1",
            apiModel: "deepseek-chat",
            apiTimeout: 45,
            apiTemperature: 0.5,
            apiMaxTokens: 2048,
        });
        expect(applied.openAI.apiKey).toBe("local-36-key");
        expect(applied.providers).toBeUndefined();
    });

    it("skips the ai module when a modern profile has no migratable provider", async () => {
        const profile = {
            id: "a3",
            meta: { id: "a3", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.8.1", description: "" },
            conf: { ai: { providers: [] as any[] } },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({ conf: { ai: { openAI: { apiKey: "k" } } } });

        await expect(mgr.applyProfile("a3", ["ai" as any])).resolves.toMatchObject({ applied: [], migrated: [], skipped: ["ai"] });
        expect(apiMocks.setConfModule).not.toHaveBeenCalled();
    });

    it("applies as-is when profile and device share the same shape", async () => {
        const profile = {
            id: "a4",
            meta: { id: "a4", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.8.1", description: "" },
            conf: { ai: { providers: [{ enabled: true, baseURL: "https://x", models: [] as any[] }] } },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({ conf: { ai: { providers: [] } } });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        await expect(mgr.applyProfile("a4", ["ai" as any])).resolves.toMatchObject({ applied: ["ai"], migrated: [], skipped: [] });
        expect(apiMocks.setConfModule).toHaveBeenCalledWith("ai", expect.objectContaining({ providers: expect.any(Array) }));
    });
});

describe("ConfigManager — layout module", () => {
    it("captureCurrentConf reads layouts from local storage, not conf.json", async () => {
        const mgr = new ConfigManager();
        apiMocks.getConf.mockResolvedValue({ conf: { editor: { fontSize: 16 } } });
        apiMocks.getLocalStorage.mockResolvedValue({
            "local-layouts": [{ name: "work", time: 1, layout: { direction: "lr" } }],
        });

        const conf = await mgr.getCurrentConf(["layout" as any]);
        expect(conf.layout).toEqual({ layouts: [{ name: "work", time: 1, layout: { direction: "lr" } }] });
    });

    it("omits the layout module when no layout has been saved", async () => {
        const mgr = new ConfigManager();
        apiMocks.getLocalStorage.mockResolvedValue({});

        const conf = await mgr.getCurrentConf(["layout" as any]);
        expect(conf.layout).toBeUndefined();
    });

    it("applyProfile routes layout data through setConfModule", async () => {
        const profile = {
            id: "p4",
            meta: { id: "p4", name: "n", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "", description: "" },
            conf: { layout: { layouts: [{ name: "work", time: 1, layout: {} }] } },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({ conf: {} });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        await expect(mgr.applyProfile("p4", ["layout" as any])).resolves.toMatchObject({ applied: ["layout"], migrated: [], skipped: [] });
        expect(apiMocks.setConfModule).toHaveBeenCalledWith(
            "layout",
            expect.objectContaining({ layouts: [{ name: "work", time: 1, layout: {} }] }),
        );
    });
});

describe("ConfigManager — SiYuan 3.9 compatibility", () => {
    it("migrates legacy account (displayVIP/displayTitle) into appearance.entryVisibility via setEntryVisibility on SiYuan ≥3.9", async () => {
        const profile = {
            id: "s39-1",
            meta: { id: "s39-1", name: "3.8 profile", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.8.9", description: "" },
            conf: {
                editor: { fontSize: 17 },
                account: { displayTitle: false, displayVIP: false },
            },
        };
        const mgr = installManagerWithProfile(profile);
        // SiYuan ≥3.9 omits `conf.account` completely and uses entryVisibility
        apiMocks.getConf.mockResolvedValue({
            conf: {
                editor: { fontSize: 16 },
                appearance: { entryVisibility: { version: 8, active: "full", profiles: [] } },
            },
        });
        apiMocks.setConfModule.mockResolvedValue(undefined);
        apiMocks.setEntryVisibility.mockImplementation(async (ev: any) => ev);

        const res = await mgr.applyProfile("s39-1", ["editor", "account"]);
        expect(res).toEqual({
            applied: ["editor", "account"],
            migrated: [{ module: "account", direction: "toNewer" }],
            skipped: [],
        });
        expect(apiMocks.setConfModule).toHaveBeenCalledTimes(1);
        expect(apiMocks.setConfModule).toHaveBeenCalledWith("editor", { fontSize: 17 });
        expect(apiMocks.setEntryVisibility).toHaveBeenCalledTimes(1);
        const appliedEV = apiMocks.setEntryVisibility.mock.calls[0][0];
        expect(appliedEV.profiles).toHaveLength(1);
        expect(appliedEV.active).toBe(appliedEV.profiles[0].id);
        expect(appliedEV.profiles[0].entries).toMatchObject({
            "topBar.toolbarVIP": false,
            "topBar.toolbarTitle": false,
        });
    });

    it("folds legacy account into appearance.entryVisibility when both appearance and account are applied on SiYuan ≥3.9", async () => {
        const profile = {
            id: "s39-fold",
            meta: { id: "s39-fold", name: "3.8 full profile", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.8.9", description: "" },
            conf: {
                appearance: {
                    themeLight: "daylight",
                    themeDark: "midnight",
                    icon: "litheness",
                    entryVisibility: { version: 3, active: "simple", profiles: [] },
                },
                account: { displayVIP: false, displayTitle: true },
            },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({
            conf: {
                appearance: {
                    themeLight: "daylight",
                    themeDark: "midnight",
                    icon: "litheness",
                    lightThemes: [{ name: "daylight" }],
                    darkThemes: [{ name: "midnight" }],
                    icons: [{ name: "litheness" }],
                    entryVisibility: { version: 8, active: "full", profiles: [] },
                },
            },
        });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        const res = await mgr.applyProfile("s39-fold", ["appearance", "account"]);
        expect(res).toEqual({
            applied: ["appearance", "account"],
            migrated: [{ module: "account", direction: "toNewer" }],
            skipped: [],
        });
        expect(apiMocks.setConfModule).toHaveBeenCalledTimes(1);
        const appliedAppearance = apiMocks.setConfModule.mock.calls[0][1];
        expect(appliedAppearance.entryVisibility.version).toBe(8);
        expect(appliedAppearance.entryVisibility.profiles).toHaveLength(1);
        expect(appliedAppearance.entryVisibility.profiles[0]).toMatchObject({
            defaults: "simple",
            entries: {
                "topBar.toolbarVIP": false,
                "topBar.toolbarTitle": true,
            },
        });
        expect(apiMocks.setEntryVisibility).not.toHaveBeenCalled();
    });

    it("reverse-migrates SiYuan 3.9 entryVisibility topBar.toolbarVIP/toolbarTitle into conf.account on SiYuan ≤3.8", async () => {
        const profile = {
            id: "s39-to-38",
            meta: { id: "s39-to-38", name: "3.9 profile", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.9.1", description: "" },
            conf: {
                appearance: {
                    themeLight: "daylight",
                    themeDark: "midnight",
                    icon: "litheness",
                    entryVisibility: {
                        version: 8,
                        active: "c1",
                        profiles: [
                            {
                                id: "c1",
                                name: "Custom",
                                defaults: "full",
                                entries: { "topBar.toolbarVIP": false, "topBar.toolbarTitle": true },
                                orders: {},
                            },
                        ],
                    },
                },
            },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({
            conf: {
                appearance: {
                    themeLight: "daylight",
                    themeDark: "midnight",
                    icon: "litheness",
                    lightThemes: [{ name: "daylight" }],
                    darkThemes: [{ name: "midnight" }],
                    icons: [{ name: "litheness" }],
                },
                account: { displayVIP: true, displayTitle: true },
            },
        });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        const res = await mgr.applyProfile("s39-to-38", ["appearance"]);
        expect(res).toEqual({
            applied: ["appearance", "account"],
            migrated: [{ module: "account", direction: "toOlder" }],
            skipped: [],
        });
        expect(apiMocks.setConfModule).toHaveBeenCalledWith("account", {
            displayVIP: false,
            displayTitle: true,
        });
    });

    it("applySingleSetting migrates a single account setting into entryVisibility on SiYuan ≥3.9", async () => {
        const mgr = new ConfigManager();
        apiMocks.getConf.mockResolvedValue({
            conf: {
                appearance: { entryVisibility: { version: 8, active: "full", profiles: [] } },
            },
        });
        apiMocks.setEntryVisibility.mockImplementation(async (ev: any) => ev);

        await mgr.applySingleSetting("account", "displayVIP", false);
        expect(apiMocks.setEntryVisibility).toHaveBeenCalledTimes(1);
        const ev = apiMocks.setEntryVisibility.mock.calls[0][0];
        expect(ev.profiles[0].entries).toEqual({
            "topBar.toolbarVIP": false,
            "topBar.toolbarTitle": true,
        });
    });

    it("still applies the account module on SiYuan ≤3.8 where conf.account exists", async () => {
        const profile = {
            id: "s38-1",
            meta: { id: "s38-1", name: "3.8 profile", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.8.9", description: "" },
            conf: {
                account: { displayTitle: false, displayVIP: false },
            },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({
            conf: { account: { displayTitle: true, displayVIP: true } },
        });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        const res = await mgr.applyProfile("s38-1", ["account"]);
        expect(res).toEqual({
            applied: ["account"],
            migrated: [],
            skipped: [],
        });
        expect(apiMocks.setConfModule).toHaveBeenCalledWith("account", { displayTitle: false, displayVIP: false });
    });

    it("strips ChatGPT accountID, builtinDefault, and appearance.lockScreenWallpaper when capturing 3.9 config", async () => {
        const mgr = new ConfigManager();
        apiMocks.getConf.mockResolvedValue({
            conf: {
                appearance: {
                    mode: 1,
                    lockScreenWallpaper: true,
                },
                ai: {
                    providers: [
                        { id: "p1", authType: "chatgpt", accountID: "acc-local", enabled: true, models: [] },
                    ],
                    agent: {
                        modelId: "m1",
                        builtinDefault: { modelId: "builtin:deepseek/deepseek-flash", workspaceDir: "/ws", deviceId: "d1" },
                    },
                },
            },
        });

        const captured = await mgr.getCurrentConf(["appearance", "ai"]);
        expect(captured.appearance).toEqual({ mode: 1 });
        expect("lockScreenWallpaper" in captured.appearance).toBe(false);
        expect("accountID" in captured.ai.providers[0]).toBe(false);
        expect("builtinDefault" in captured.ai.agent).toBe(false);
    });

    it("preserves local ChatGPT accountID and lockScreenWallpaper when applying a profile on SiYuan 3.9", async () => {
        const profile = {
            id: "s39-2",
            meta: { id: "s39-2", name: "3.9 profile", platform: "all", createdAt: "", updatedAt: "", sourceDevice: "", siyuanVersion: "3.9.1", description: "" },
            conf: {
                appearance: {
                    mode: 1,
                    themeDark: "midnight",
                    lockScreenWallpaper: false,
                },
                ai: {
                    providers: [
                        { id: "p1", authType: "chatgpt", accountID: "foreign-acc", enabled: true, models: [{ id: "m1", name: "gpt-5", enabled: true }] },
                    ],
                    agent: { modelId: "m1" },
                },
            },
        };
        const mgr = installManagerWithProfile(profile);
        apiMocks.getConf.mockResolvedValue({
            conf: {
                appearance: {
                    mode: 0,
                    themeDark: "midnight",
                    lockScreenWallpaper: true,
                    darkThemes: [{ name: "midnight", label: "midnight" }],
                    lightThemes: [],
                    icons: [],
                },
                ai: {
                    providers: [
                        { id: "p1", authType: "chatgpt", accountID: "local-acc", enabled: true, models: [] },
                    ],
                    agent: {
                        modelId: "old",
                        builtinDefault: { modelId: "builtin:deepseek/deepseek-flash", workspaceDir: "/local", deviceId: "dev" },
                    },
                },
            },
        });
        apiMocks.setConfModule.mockResolvedValue(undefined);

        const res = await mgr.applyProfile("s39-2", ["appearance", "ai"]);
        expect(res).toEqual({ applied: ["appearance", "ai"], migrated: [], skipped: [] });

        const appliedAppearance = apiMocks.setConfModule.mock.calls.find((c) => c[0] === "appearance")?.[1];
        expect(appliedAppearance.lockScreenWallpaper).toBe(true);

        const appliedAI = apiMocks.setConfModule.mock.calls.find((c) => c[0] === "ai")?.[1];
        expect(appliedAI.providers[0].accountID).toBe("local-acc");
        expect(appliedAI.agent.builtinDefault).toEqual({
            modelId: "builtin:deepseek/deepseek-flash",
            workspaceDir: "/local",
            deviceId: "dev",
        });
    });
});
