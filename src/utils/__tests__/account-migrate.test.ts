import { describe, it, expect } from "vitest";
import {
    applyAccountToEntryVisibility,
    ENTRY_VISIBILITY_VERSION_39,
    extractAccountFromEntryVisibility,
    is39EntryVisibility,
    isLegacyAccount,
    TOPBAR_TITLE_ENTRY,
    TOPBAR_VIP_ENTRY,
} from "../account-migrate";

describe("account-migrate helpers", () => {
    it("detects legacy account payloads and 3.9 entryVisibility shapes", () => {
        expect(isLegacyAccount({ displayVIP: false, displayTitle: true })).toBe(true);
        expect(isLegacyAccount({ displayVIP: true })).toBe(true);
        expect(isLegacyAccount({})).toBe(false);
        expect(isLegacyAccount(null)).toBe(false);

        expect(is39EntryVisibility({ version: 8, active: "full", profiles: [] })).toBe(true);
        expect(is39EntryVisibility({ version: 3, active: "full", profiles: [] })).toBe(false);
        expect(
            is39EntryVisibility({
                version: 7,
                active: "c1",
                profiles: [{ id: "c1", name: "Custom", entries: { [TOPBAR_VIP_ENTRY]: false }, orders: {} }],
            }),
        ).toBe(true);
    });

    it("extracts effective VIP/title visibility from built-in and custom entryVisibility profiles", () => {
        expect(extractAccountFromEntryVisibility(undefined)).toEqual({ displayVIP: true, displayTitle: true });
        expect(extractAccountFromEntryVisibility({ version: 8, active: "full", profiles: [] })).toEqual({
            displayVIP: true,
            displayTitle: true,
        });
        expect(extractAccountFromEntryVisibility({ version: 8, active: "simple", profiles: [] })).toEqual({
            displayVIP: true,
            displayTitle: true,
        });
        expect(
            extractAccountFromEntryVisibility({
                version: 8,
                active: "c1",
                profiles: [
                    {
                        id: "c1",
                        name: "Custom",
                        defaults: "full",
                        entries: { [TOPBAR_VIP_ENTRY]: false },
                        orders: {},
                    },
                ],
            }),
        ).toEqual({ displayVIP: false, displayTitle: true });
    });

    it("keeps built-in full/simple preset untouched when both displayVIP and displayTitle are true", () => {
        const base = { version: 8, active: "simple", profiles: [] };
        const out = applyAccountToEntryVisibility({ displayVIP: true, displayTitle: true }, base);
        expect(out).toEqual(base);
    });

    it("creates and activates a custom entryVisibility profile inheriting active template when hiding VIP on built-in preset", () => {
        const base = { version: 3, active: "simple", profiles: [] };
        const out = applyAccountToEntryVisibility({ displayVIP: false, displayTitle: true }, base);

        expect(out.version).toBe(ENTRY_VISIBILITY_VERSION_39);
        expect(out.profiles).toHaveLength(1);
        expect(out.active).toBe(out.profiles[0].id);
        expect(out.profiles[0]).toMatchObject({
            name: "Custom profile",
            defaults: "simple",
            entries: {
                [TOPBAR_VIP_ENTRY]: false,
                [TOPBAR_TITLE_ENTRY]: true,
            },
        });
    });

    it("updates an already-active custom entryVisibility profile in place without duplicating profiles", () => {
        const base = {
            version: 8,
            active: "my-custom",
            profiles: [
                {
                    id: "my-custom",
                    name: "My Custom",
                    defaults: "full",
                    entries: { "topBar.barSearch": false, [TOPBAR_VIP_ENTRY]: true },
                    orders: { topBar: ["barSync"] },
                },
            ],
        };
        const out = applyAccountToEntryVisibility({ displayVIP: false, displayTitle: false }, base);

        expect(out.profiles).toHaveLength(1);
        expect(out.active).toBe("my-custom");
        expect(out.profiles[0].entries).toEqual({
            "topBar.barSearch": false,
            [TOPBAR_VIP_ENTRY]: false,
            [TOPBAR_TITLE_ENTRY]: false,
        });
        expect(out.profiles[0].orders).toEqual({ topBar: ["barSync"] });
    });
});
