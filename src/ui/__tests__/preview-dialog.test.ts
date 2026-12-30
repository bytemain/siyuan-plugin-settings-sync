import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dialogCalls: Array<{
    title: string;
    content: string;
    width?: string;
    container: {
        innerHTML: string;
        querySelector: (sel: string) => any;
        querySelectorAll: (sel: string) => any[];
    };
}> = [];

vi.mock("siyuan", () => {
    class MockDialog {
        public element: any;
        public destroy = vi.fn();

        constructor(opts: { title: string; content: string; width?: string }) {
            const diffContent = {
                innerHTML: "",
                querySelectorAll: () => [],
            };
            const container = {
                innerHTML: opts.content,
                querySelector: (sel: string) => {
                    if (sel === '[data-container="diff-content"]') {
                        return diffContent;
                    }
                    return { addEventListener: vi.fn() };
                },
                querySelectorAll: () => [],
            };
            this.element = {
                querySelector: () => container,
            };
            dialogCalls.push({ ...opts, container });
        }
    }

    return {
        Dialog: MockDialog,
        showMessage: vi.fn(),
    };
});

import { openPreviewDialog, openUpdatePreviewDialog } from "../preview-dialog";

describe("preview-dialog mobile layout & Issue #46 regression guard", () => {
    beforeEach(() => {
        dialogCalls.length = 0;
    });

    function createMockConfigManager() {
        return {
            getProfile: vi.fn().mockResolvedValue({
                meta: {
                    id: "p1",
                    name: "思源默认配置",
                    platform: "windows",
                    sourceDevice: "WinPC",
                    siyuanVersion: "3.8.1",
                    createdAt: "2026-12-29T00:00:00Z",
                    updatedAt: "2026-12-29T00:00:00Z",
                    modules: ["editor", "appearance"],
                },
                conf: {
                    editor: { fontSize: 18, codeLineWrap: true },
                    appearance: { mode: 1 },
                },
            }),
            getCurrentConf: vi.fn().mockResolvedValue({
                editor: { fontSize: 16, codeLineWrap: false },
                appearance: { mode: 0, entryVisibility: { version: 8, active: "full" } },
            }),
            getSkipKeys: vi.fn().mockReturnValue([]),
            getDeviceInfo: vi.fn().mockReturnValue({
                platform: "android",
                deviceName: "Pixel",
                siyuanVersion: "3.9.1",
            }),
        } as any;
    }

    it("adds settings-sync--mobile and 100% width on mobile while preserving warning + full diff table + modules", async () => {
        const cm = createMockConfigManager();
        const profileMeta = {
            id: "p1",
            name: "思源默认配置",
            platform: "windows" as const,
            sourceDevice: "WinPC",
            siyuanVersion: "3.8.1",
            createdAt: "2026-12-29T00:00:00Z",
            updatedAt: "2026-12-29T00:00:00Z",
            modules: ["editor", "appearance"] as any,
        };

        openPreviewDialog(cm, profileMeta, {}, true);
        expect(dialogCalls).toHaveLength(1);
        expect(dialogCalls[0].width).toBe("100%");
        expect(dialogCalls[0].content).toContain("settings-sync__preview-dialog settings-sync--mobile b3-dialog__content");

        // Wait for async profile/diff load
        await new Promise((r) => setTimeout(r, 10));
        const renderedHtml = dialogCalls[0].container.innerHTML;

        // Both platform + version warnings AND the diff table rows AND module checkboxes render together
        expect(renderedHtml).toContain("settings-sync__warning");
        expect(renderedHtml).toContain("settings-sync__diff-table");
        expect(renderedHtml).toContain("fontSize");
        expect(renderedHtml).toContain("codeLineWrap");
        expect(renderedHtml).toContain("settings-sync__preview-modules");
        expect(renderedHtml).toContain("settings-sync__form-actions");
    });

    it("omits settings-sync--mobile and uses 800px width on desktop", () => {
        const cm = createMockConfigManager();
        const profileMeta = {
            id: "p1",
            name: "Desktop Profile",
            platform: "windows" as const,
            sourceDevice: "WinPC",
            siyuanVersion: "3.9.1",
            createdAt: "2026-12-29T00:00:00Z",
            updatedAt: "2026-12-29T00:00:00Z",
            modules: ["editor"] as any,
        };

        openPreviewDialog(cm, profileMeta, {}, false);
        openUpdatePreviewDialog(cm, profileMeta, {}, () => {}, true);

        expect(dialogCalls[0].width).toBe("800px");
        expect(dialogCalls[0].content).not.toContain("settings-sync--mobile");

        expect(dialogCalls[1].width).toBe("100%");
        expect(dialogCalls[1].content).toContain("settings-sync__preview-dialog settings-sync--mobile b3-dialog__content");
    });

    it("guards index.scss against flex-shrinking diff content when warnings are shown (Issue #46)", () => {
        const scssPath = path.resolve(__dirname, "../../index.scss");
        const scss = fs.readFileSync(scssPath, "utf8");

        // Direct children of __preview-dialog must never flex-shrink to 0 when
        // warning banners and module checkboxes exceed 70vh on mobile screens.
        expect(scss).toMatch(/&__preview-dialog\s*\{[\s\S]*?>\s*\*\s*\{\s*flex-shrink:\s*0;/);
        // Mobile override must uncap __preview-content max-height so the dialog
        // scrolls cleanly as a single vertical container without crushing rows.
        expect(scss).toMatch(/\.settings-sync__preview-content\s*\{[\s\S]*?max-height:\s*none;/);
        // Mobile diff keys must wrap instead of truncating with ellipsis (no hover tooltips on touch).
        expect(scss).toMatch(/\.settings-sync__diff-key\s*\{[\s\S]*?white-space:\s*normal;/);
    });
});
