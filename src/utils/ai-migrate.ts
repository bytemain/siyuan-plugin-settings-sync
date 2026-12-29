/**
 * Cross-version migration for the `ai` config module.
 *
 * SiYuan 3.8 restructured the AI settings: the single `ai.openAI` section
 * (≤3.6.x) became a provider list (`ai.providers[]`) plus per-scene model
 * references (`ai.agent` / `ai.editing` / `ai.imageGeneration`) and new
 * `embedding` / `rerank` / `mcp` sections. Applying a profile across that
 * boundary with the raw payload would either be dropped wholesale by the
 * kernel's JSON unmarshal (legacy → modern) or wipe the target's settings
 * with a near-empty object (modern → legacy).
 *
 * These helpers migrate the mappable subset between the two shapes:
 * provider credentials/endpoint, the chat model, temperature and max
 * tokens. Everything without a counterpart (proxy, user agent, Azure API
 * version, max contexts on the legacy side; embedding / rerank / MCP /
 * image generation on the modern side) is intentionally left untouched.
 *
 * Detection is shape-based rather than version-based so it keeps working
 * for any kernel that exposes either structure.
 */

/** True when the AI config uses the ≤3.6.x shape (`ai.openAI`). */
export function isLegacyAI(data: any): boolean {
    return !!data && typeof data === "object" && !!data.openAI && typeof data.openAI === "object";
}

/** True when the AI config uses the ≥3.8 shape (`ai.providers`). */
export function isModernAI(data: any): boolean {
    return !!data && typeof data === "object" && Array.isArray(data.providers);
}

/**
 * SiYuan 3.9's built-in pay-as-you-go cloud model identifier
 * (`kernel/model/ai_builtin_cloud.go`: `BuiltinAIModelID`).
 * Choices referencing this model are bound to the originating workspace,
 * device and user authorization scope, and are stripped during export/import
 * by SiYuan's own `exportConf` / `importConf`.
 */
export const BUILTIN_AI_MODEL_ID = "builtin:deepseek/deepseek-flash";

/**
 * Strip machine- and workspace-bound runtime state from a modern (≥3.8 / ≥3.9)
 * AI config before saving or diffing a profile, matching SiYuan 3.9's own
 * `exportConf` sanitization (`kernel/api/system.go`):
 *
 *  - `providers[].accountID`: runtime projection of the local workspace's
 *    ChatGPT OAuth binding file (`kernel/conf/ai.go`: `ClearChatGPTAccountIDs`).
 *  - `agent.builtinDefault` / `editing.builtinDefault` / `memory.builtinDefault`:
 *    pay-as-you-go default model records pinned to `workspaceDir` & `deviceId`.
 *  - `memory` when `modelId === BUILTIN_AI_MODEL_ID`: per-workspace automatic
 *    memory authorization scope (`preserveLocalBuiltinAIChoices(ai, nil)`).
 */
export function sanitizeModernAIForSync(aiData: any): any {
    if (!isModernAI(aiData)) {
        return aiData;
    }
    for (const provider of aiData.providers) {
        if (provider && typeof provider === "object" && "accountID" in provider) {
            delete provider.accountID;
        }
    }
    if (aiData.agent && typeof aiData.agent === "object" && "builtinDefault" in aiData.agent) {
        delete aiData.agent.builtinDefault;
    }
    if (aiData.editing && typeof aiData.editing === "object" && "builtinDefault" in aiData.editing) {
        delete aiData.editing.builtinDefault;
    }
    if (aiData.memory && typeof aiData.memory === "object") {
        delete aiData.memory.builtinDefault;
        if (aiData.memory.modelId === BUILTIN_AI_MODEL_ID) {
            aiData.memory.enabled = false;
            aiData.memory.modelId = "";
            aiData.memory.reasoningEffort = "";
        }
    }
    return aiData;
}

/**
 * Sanitize incoming modern AI data and restore the current workspace's own
 * machine/workspace-bound bindings before calling `/api/setting/setAI`:
 *
 *  - Clears any foreign `providers[].accountID` or `*.builtinDefault` carried
 *    by the profile so `SetAI` never writes a dangling ChatGPT account ID into
 *    the local workspace binding file or revokes local builtin scopes with
 *    another device's `workspaceDir` / `deviceId`.
 *  - Re-attaches the target workspace's existing ChatGPT `accountID` when a
 *    `chatgpt` provider shares the same `id` (`LoadChatGPTAccountBindings`).
 *  - Preserves the target workspace's local `builtinDefault` choices and
 *    builtin-model automatic memory config (`preserveLocalBuiltinAIChoices`).
 */
export function preserveLocalModernAIBindings(targetAI: any, localAI: any): any {
    if (!isModernAI(targetAI)) {
        return targetAI;
    }
    sanitizeModernAIForSync(targetAI);
    if (!isModernAI(localAI)) {
        return targetAI;
    }

    const localChatGPTBindings = new Map<string, string>();
    for (const p of localAI.providers) {
        if (
            p &&
            typeof p === "object" &&
            p.authType === "chatgpt" &&
            typeof p.id === "string" &&
            p.id !== "" &&
            typeof p.accountID === "string" &&
            p.accountID !== ""
        ) {
            localChatGPTBindings.set(p.id, p.accountID);
        }
    }
    if (localChatGPTBindings.size > 0) {
        for (const p of targetAI.providers) {
            if (p && typeof p === "object" && p.authType === "chatgpt" && typeof p.id === "string") {
                const boundAccountId = localChatGPTBindings.get(p.id);
                if (boundAccountId) {
                    p.accountID = boundAccountId;
                }
            }
        }
    }

    if (localAI.agent?.builtinDefault != null && targetAI.agent && typeof targetAI.agent === "object") {
        targetAI.agent.builtinDefault = JSON.parse(JSON.stringify(localAI.agent.builtinDefault));
    }
    if (localAI.editing?.builtinDefault != null && targetAI.editing && typeof targetAI.editing === "object") {
        targetAI.editing.builtinDefault = JSON.parse(JSON.stringify(localAI.editing.builtinDefault));
    }
    const targetHasCustomMemoryModel =
        typeof targetAI.memory?.modelId === "string" &&
        targetAI.memory.modelId !== "" &&
        targetAI.memory.modelId !== BUILTIN_AI_MODEL_ID;
    if (
        !targetHasCustomMemoryModel &&
        localAI.memory &&
        typeof localAI.memory === "object" &&
        localAI.memory.modelId === BUILTIN_AI_MODEL_ID
    ) {
        targetAI.memory = JSON.parse(JSON.stringify(localAI.memory));
    }

    return targetAI;
}

/**
 * Migrate a legacy (≤3.6.x) AI config into the modern (≥3.8) shape.
 *
 * The result is built on top of a deep clone of `currentAI` (the target
 * device's current modern config) so that sections which did not exist in
 * the legacy shape — MCP servers, embedding, rerank, image generation —
 * keep their local values instead of being reset to kernel defaults.
 *
 * The migrated provider is matched by `baseURL` when possible, otherwise
 * appended. Provider / model IDs are left empty on purpose: the kernel's
 * `setAI` handler runs `Normalize()` + `ReconcileModelIDs()`, which assigns
 * IDs and resolves the name-based `modelId` references written here.
 */
export function migrateLegacyAI(legacyAI: any, currentAI: any): any {
    const src = legacyAI.openAI;
    const base = isModernAI(currentAI) ? JSON.parse(JSON.stringify(currentAI)) : {};
    if (!Array.isArray(base.providers)) base.providers = [];

    let provider = null;
    if (typeof src.apiBaseURL === "string" && src.apiBaseURL !== "") {
        provider = base.providers.find((p: any) => p && p.baseURL === src.apiBaseURL) || null;
    }
    if (!provider) {
        provider = { enabled: true, models: [] };
        base.providers.push(provider);
    }
    if (typeof provider.enabled !== "boolean") provider.enabled = true;
    if (typeof src.apiKey === "string" && src.apiKey !== "") provider.apiKey = src.apiKey;
    if (typeof src.apiBaseURL === "string" && src.apiBaseURL !== "") provider.baseURL = src.apiBaseURL;
    if (typeof src.apiTimeout === "number" && src.apiTimeout > 0) provider.requestTimeout = src.apiTimeout;
    if (!Array.isArray(provider.models)) provider.models = [];

    const modelName = typeof src.apiModel === "string" ? src.apiModel : "";
    if (modelName) {
        let model = provider.models.find((m: any) => m && m.name === modelName);
        if (!model) {
            model = { name: modelName, enabled: true };
            provider.models.push(model);
        } else {
            model.enabled = true;
        }
        // Name-based reference — the kernel reconciles it into a model ID.
        if (!base.agent || typeof base.agent !== "object") base.agent = {};
        if (!base.editing || typeof base.editing !== "object") base.editing = {};
        base.agent.modelId = modelName;
        base.editing.modelId = modelName;
        if (typeof src.apiTemperature === "number" && src.apiTemperature > 0) {
            base.agent.temperature = src.apiTemperature;
            base.editing.temperature = src.apiTemperature;
        }
        if (typeof src.apiMaxTokens === "number" && src.apiMaxTokens > 0) {
            base.agent.maxCompletionTokens = src.apiMaxTokens;
            base.editing.maxCompletionTokens = src.apiMaxTokens;
        }
    }
    return base;
}

/**
 * Migrate a modern (≥3.8) AI config into the legacy (≤3.6.x) shape.
 *
 * Returns null when the modern config has no usable provider/model —
 * callers should skip the module rather than apply an empty `openAI`
 * object that would wipe the target device's working AI settings.
 *
 * Sections with no legacy counterpart (embedding, rerank, MCP, image
 * generation) are dropped by design.
 */
export function migrateModernAIToLegacy(modernAI: any): any | null {
    const providers = Array.isArray(modernAI?.providers) ? modernAI.providers : [];
    const usable = (p: any) => p && p.enabled && Array.isArray(p.models) && p.models.some((m: any) => m && m.enabled && m.name);
    const provider = providers.find(usable) || providers.find((p: any) => p && Array.isArray(p.models) && p.models.length > 0);
    if (!provider) {
        return null;
    }
    const models = provider.models.filter((m: any) => m && m.name);
    const model = models.find((m: any) => m.enabled) || models[0];
    if (!model) {
        return null;
    }

    const editing = modernAI.editing && typeof modernAI.editing === "object" ? modernAI.editing : {};
    const agent = modernAI.agent && typeof modernAI.agent === "object" ? modernAI.agent : {};
    return {
        openAI: {
            apiKey: typeof provider.apiKey === "string" ? provider.apiKey : "",
            apiBaseURL: typeof provider.baseURL === "string" ? provider.baseURL : "",
            apiTimeout: typeof provider.requestTimeout === "number" && provider.requestTimeout > 0 ? provider.requestTimeout : 30,
            apiModel: model.name,
            apiTemperature: editing.temperature || agent.temperature || 1.0,
            apiMaxTokens: editing.maxCompletionTokens || agent.maxCompletionTokens || 0,
            // Legacy-only fields without a modern counterpart: kernel defaults.
            apiMaxContexts: 7,
            apiProvider: "OpenAI",
            apiVersion: "",
            apiProxy: "",
            apiUserAgent: "",
        },
    };
}
