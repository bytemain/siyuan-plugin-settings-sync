import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchPostMock = vi.fn();
vi.mock("siyuan", () => ({
    Constants: { SIYUAN_VERSION: "3.9.1" },
    Dialog: vi.fn(),
    showMessage: vi.fn(),
    fetchPost: (...args: any[]) => fetchPostMock(...args),
}));

import {
    CONFIG_MODULES,
    DEFAULT_SKIP_KEYS,
    hasKernelSettingRevisionSync,
    isLiveApplyModule,
    setKernelSettingRevisionSync,
} from "../types";
import { getConf, setConfModule, setEntryVisibility } from "../siyuan-api";
import { ConfigManager } from "../config-manager";
import { prepareDiffData } from "../../ui/preview-dialog";
import { buildApplySuccessMessage } from "../../utils/apply-message";

beforeEach(() => {
    fetchPostMock.mockReset();
    setKernelSettingRevisionSync(false);
    delete (globalThis as any).window;
});

describe("First-Principles Contract 1 — Semantic Conservation across SiYuan 3.6 / 3.8 / 3.9", () => {
    it("migrates legacy ≤3.8 fileTree click booleans and maxListCount into ≥3.9 click modes and docTreeBatchSize", async () => {
        const profile38 = {
            id: "ft-38",
            meta: {
                id: "ft-38",
                name: "3.8 Desktop",
                platform: "darwin",
                createdAt: "",
                updatedAt: "",
                sourceDevice: "Mac",
                siyuanVersion: "3.8.1",
                description: "",
            },
            conf: {
                fileTree: {
                    alwaysSelectOpenedFile: true,
                    docIconClickExpand: true,
                    parentDocClickExpand: true,
                    maxListCount: 1024,
                },
                editor: {
                    fontSize: 17,
                    rtl: true,
                },
            },
        };

        const appliedPayloads: Record<string, any> = {};
        fetchPostMock.mockImplementation((url: string, payload: any, cb: (r: any) => void) => {
            if (url === "/api/file/getFile" && payload.path.endsWith("ft-38.json")) {
                cb(profile38);
                return;
            }
            if (url === "/api/system/getConf") {
                cb({
                    code: 0,
                    data: {
                        revision: 5,
                        conf: {
                            fileTree: {
                                alwaysSelectOpenedFile: false,
                                docIconClickMode: 0,
                                parentDocTitleClickMode: 0,
                                maxListCount: 512,
                                docTreeBatchSize: 512,
                            },
                            editor: {
                                fontSize: 16,
                                rtl: false,
                                rtlFollowLang: true,
                                emoji: ["1f525"],
                            },
                        },
                    },
                });
                return;
            }
            if (url === "/api/setting/setFiletree") {
                appliedPayloads.fileTree = payload;
                cb({ code: 0, data: payload });
                return;
            }
            if (url === "/api/setting/setEditor") {
                appliedPayloads.editor = payload;
                cb({ code: 0, data: payload });
                return;
            }
            cb({ code: 0, data: [] });
        });

        const mgr = new ConfigManager();
        const res = await mgr.applyProfile("ft-38", ["fileTree", "editor"]);

        expect(res.applied).toEqual(["fileTree", "editor"]);
        expect(res.migrated).toEqual([{ module: "fileTree", direction: "toNewer" }]);
        expect(appliedPayloads.fileTree).toMatchObject({
            alwaysSelectOpenedFile: true,
            docIconClickMode: 1,
            parentDocTitleClickMode: 1,
            maxListCount: 1024,
            docTreeBatchSize: 1024,
        });
        expect("docIconClickExpand" in appliedPayloads.fileTree).toBe(false);
        expect("parentDocClickExpand" in appliedPayloads.fileTree).toBe(false);

        // ApplySavedConfMigrations parity: legacy explicit `rtl` without
        // `rtlFollowLang` must set `rtlFollowLang: false` so 3.9 doesn't
        // override it with UI language direction; local MRU emoji is preserved.
        expect(appliedPayloads.editor).toMatchObject({
            fontSize: 17,
            rtl: true,
            rtlFollowLang: false,
            emoji: ["1f525"],
        });
    });

    it("reverse-migrates ≥3.9 fileTree click modes back to ≤3.8 click booleans", async () => {
        const profile39 = {
            id: "ft-39",
            meta: {
                id: "ft-39",
                name: "3.9 Desktop",
                platform: "darwin",
                createdAt: "",
                updatedAt: "",
                sourceDevice: "Mac",
                siyuanVersion: "3.9.1",
                description: "",
            },
            conf: {
                fileTree: {
                    docIconClickMode: 1,
                    parentDocTitleClickMode: 2,
                    maxListCount: 512,
                },
            },
        };

        let appliedFileTree: any;
        fetchPostMock.mockImplementation((url: string, payload: any, cb: (r: any) => void) => {
            if (url === "/api/file/getFile" && payload.path.endsWith("ft-39.json")) {
                cb(profile39);
                return;
            }
            if (url === "/api/system/getConf") {
                cb({
                    code: 0,
                    data: {
                        conf: {
                            fileTree: {
                                docIconClickExpand: false,
                                parentDocClickExpand: false,
                                maxListCount: 512,
                            },
                        },
                    },
                });
                return;
            }
            if (url === "/api/setting/setFiletree") {
                appliedFileTree = payload;
                cb({ code: 0, data: payload });
                return;
            }
            cb({ code: 0, data: [] });
        });

        const mgr = new ConfigManager();
        const res = await mgr.applyProfile("ft-39", ["fileTree"]);
        expect(res).toEqual({
            applied: ["fileTree"],
            migrated: [{ module: "fileTree", direction: "toOlder" }],
            skipped: [],
        });
        expect(appliedFileTree).toMatchObject({
            docIconClickExpand: true,
            parentDocClickExpand: true,
            maxListCount: 512,
        });
        expect("docIconClickMode" in appliedFileTree).toBe(false);
    });

    it("normalizes cross-version fileTree keys in Preview diff so single-row apply targets valid 3.9 keys", () => {
        const legacy38 = { docIconClickExpand: true, parentDocClickExpand: false, maxListCount: 512 };
        const current39 = { docIconClickMode: 0, parentDocTitleClickMode: 0, maxListCount: 512, docTreeBatchSize: 512 };

        const { profileData, currentData } = prepareDiffData(
            legacy38,
            current39,
            "fileTree",
            DEFAULT_SKIP_KEYS,
            true,
        );
        expect(profileData).toEqual({
            docIconClickMode: 1,
            parentDocTitleClickMode: 0,
            maxListCount: 512,
            docTreeBatchSize: 512,
        });
        expect(currentData).toEqual(current39);
    });
});

describe("First-Principles Contract 2 — Data Portability & Diff Purity (exportConf parity)", () => {
    it("excludes editor.emoji MRU history by default on capture while preserving appearance theme labels for pre-flight checks", async () => {
        fetchPostMock.mockImplementation((url: string, _payload: any, cb: (r: any) => void) => {
            if (url === "/api/system/getConf") {
                cb({
                    code: 0,
                    data: {
                        revision: 3,
                        conf: {
                            editor: { fontSize: 16, emoji: ["1f600", "1f44d"] },
                            appearance: {
                                themeLight: "Savor",
                                lockScreenWallpaper: true,
                                lightThemes: [{ name: "Savor", label: "流畅 (Savor)" }],
                            },
                        },
                    },
                });
                return;
            }
            cb({ code: 0, data: [] });
        });

        const mgr = new ConfigManager();
        const captured = await mgr.getCurrentConf(["editor", "appearance"]);
        expect(captured.editor).toEqual({ fontSize: 16 });
        expect("emoji" in captured.editor).toBe(false);
        expect("lockScreenWallpaper" in captured.appearance).toBe(false);
        // Retained in captured data so findMissingAppearanceAssets can surface "流畅 (Savor)"
        expect(captured.appearance.lightThemes).toEqual([{ name: "Savor", label: "流畅 (Savor)" }]);
    });

    it("strips read-only installed theme/icon inventories from Preview & Update diffs", () => {
        const deviceA = {
            mode: 1,
            themeLight: "daylight",
            themeDark: "midnight",
            icon: "litheness",
            themeVer: "1.0.0",
            iconVer: "1.0.0",
            lightThemes: [
                { name: "daylight", label: "午后 (daylight)" },
                { name: "Savor", label: "流畅 (Savor)" },
            ],
            darkThemes: [{ name: "midnight", label: "深夜 (midnight)" }],
            icons: [{ name: "litheness", label: "简约 (litheness)" }],
        };
        const deviceB = {
            mode: 1,
            themeLight: "daylight",
            themeDark: "midnight",
            icon: "litheness",
            themeVer: "2.1.0",
            iconVer: "2.0.0",
            lightThemes: [{ name: "daylight", label: "daylight (Built-in)" }],
            darkThemes: [{ name: "midnight", label: "midnight (Built-in)" }],
            icons: [
                { name: "litheness", label: "litheness" },
                { name: "material", label: "material" },
            ],
        };

        const { profileData, currentData } = prepareDiffData(
            deviceA,
            deviceB,
            "appearance",
            DEFAULT_SKIP_KEYS,
        );
        expect(profileData).toEqual(currentData);
        expect(profileData).toEqual({
            mode: 1,
            themeLight: "daylight",
            themeDark: "midnight",
            icon: "litheness",
        });
    });
});

describe("First-Principles Contract 3 — Live Runtime Effect & Non-Interference with SiYuan 3.9 settingChanged", () => {
    it("leaves window.siyuan.config untouched during HTTP callbacks on ≥3.9 (revision present) so frontend diff reactions fire live", async () => {
        const oldEditor = { fontSize: 14, fullWidth: false };
        const oldAppearance = {
            themeLight: "daylight",
            themeDark: "midnight",
            icon: "litheness",
            hideToolbar: true,
            entryVisibility: { version: 8, active: "full", profiles: [] },
        };
        (globalThis as any).window = {
            siyuan: {
                config: {
                    editor: oldEditor,
                    appearance: oldAppearance,
                },
                storage: {},
            },
        };

        const calls: string[] = [];
        fetchPostMock.mockImplementation((url: string, payload: any, cb: (r: any) => void) => {
            calls.push(url);
            if (url === "/api/system/getConf") {
                cb({ code: 0, data: { revision: 12, conf: {} } });
                return;
            }
            if (url === "/api/setting/setEditor") {
                cb({ code: 0, data: payload });
                return;
            }
            if (url === "/api/setting/setAppearance") {
                cb({ code: 0, data: payload });
                return;
            }
            if (url === "/api/setting/setEntryVisibility") {
                cb({ code: 0, data: payload });
                return;
            }
            if (url === "/api/storage/setLocalStorageVal") {
                cb({ code: 0 });
                return;
            }
        });

        await getConf();
        expect(hasKernelSettingRevisionSync()).toBe(true);

        // Every synced module is live on SiYuan >=3.9 — no false restart prompt.
        for (const mod of CONFIG_MODULES) {
            expect(isLiveApplyModule(mod)).toBe(true);
        }
        expect(
            buildApplySuccessMessage(
                { applied: ["editor", "keymap", "fileTree", "appearance"], migrated: [], skipped: [] },
                { applySuccessLive: "LIVE", applySuccessNeedsRestart: "RESTART: ${modules}" },
            ),
        ).toBe("LIVE");

        const nextEditor = { fontSize: 18, fullWidth: true };
        await setConfModule("editor", nextEditor);
        // CRITICAL: window.siyuan.config.editor must STILL hold `oldEditor` right
        // after the HTTP callback so SiYuan 3.9's `refreshSettingConfig` sees
        // `!objEquals(window.siyuan.config.editor, next.editor) === true` and runs
        // `editorConfigApi.apply(next.editor)`!
        expect((globalThis as any).window.siyuan.config.editor).toBe(oldEditor);

        const nextEV = {
            version: 8,
            active: "c1",
            profiles: [{ id: "c1", name: "Custom", defaults: "full", entries: { "topBar.toolbarVIP": false }, orders: {} }],
        };
        await setConfModule("appearance", {
            ...oldAppearance,
            hideToolbar: false,
            entryVisibility: nextEV,
        });
        expect(calls).toContain("/api/setting/setAppearance");
        expect(calls).toContain("/api/setting/setEntryVisibility");
        // `oldAppearance` (`hideToolbar: true`) is preserved until WS `setAppearance`
        // / `setEntryVisibility` runs `appearanceConfigApi.apply` & `applyEntryVisibility`.
        expect((globalThis as any).window.siyuan.config.appearance.hideToolbar).toBe(true);

        await setEntryVisibility(nextEV);
        expect((globalThis as any).window.siyuan.config.appearance.entryVisibility).toBe(oldAppearance.entryVisibility);

        // Layout lives in workspace local storage (outside `settingChanged`), so
        // `window.siyuan.storage["local-layouts"]` is still updated immediately.
        await setConfModule("layout", { layouts: [{ name: "writing" }] });
        expect((globalThis as any).window.siyuan.storage["local-layouts"]).toEqual([{ name: "writing" }]);
    });

    it("falls back to direct window.siyuan.config patching and restart hints on ≤3.8 kernels (no revision)", async () => {
        (globalThis as any).window = {
            siyuan: {
                config: { editor: { fontSize: 14 }, account: { displayVIP: true } },
            },
        };

        fetchPostMock.mockImplementation((url: string, payload: any, cb: (r: any) => void) => {
            if (url === "/api/system/getConf") {
                cb({ code: 0, data: { start: false, conf: {} } });
                return;
            }
            cb({ code: 0, data: payload });
        });

        await getConf();
        expect(hasKernelSettingRevisionSync()).toBe(false);
        expect(isLiveApplyModule("editor")).toBe(false);
        expect(isLiveApplyModule("appearance")).toBe(true);

        await setConfModule("editor", { fontSize: 18 });
        expect((globalThis as any).window.siyuan.config.editor).toEqual({ fontSize: 18 });
    });
});
