import type { CkRootNode, ModelNode, OpRouteNode, ContractTypeNode, ParamSource } from '@contractkit/core';

/**
 * Split models and routes into per-tag CkRootNode instances.
 *
 * Algorithm:
 * 1. Routes are assigned to the file of their first tag (untagged → 'default')
 * 2. Models referenced by exactly one tag go into that tag's file
 * 3. Models referenced by 2+ tags go into 'shared'
 * 4. Orphan models (not referenced by any route) go into 'shared'
 *
 * Two tags can reduce to one filename ("User Accounts" and "user-accounts", or any two tags with no
 * ASCII letters). Each keeps a file of its own, the later one numbered.
 */
export function splitByTag(models: ModelNode[], routes: OpRouteNode[], routeTags: Map<OpRouteNode, string>): Map<string, CkRootNode> {
    // Step 1: Group routes by tag
    const routesByTag = new Map<string, OpRouteNode[]>();
    for (const route of routes) {
        const tag = routeTags.get(route) ?? 'default';
        const group = routesByTag.get(tag) ?? [];
        group.push(route);
        routesByTag.set(tag, group);
    }

    // Step 2: For each tag, collect which model names are referenced
    const modelsByTag = new Map<string, Set<string>>();
    for (const [tag, tagRoutes] of routesByTag) {
        const refs = new Set<string>();
        for (const route of tagRoutes) {
            collectRouteRefs(route, refs);
        }
        modelsByTag.set(tag, refs);
    }

    // Step 3: Determine which tag each model belongs to
    const modelNameToModel = new Map(models.map(m => [m.name, m]));
    const modelAssignment = new Map<string, string>(); // modelName → tag or 'shared'

    for (const model of models) {
        const tags: string[] = [];
        for (const [tag, refs] of modelsByTag) {
            if (refs.has(model.name)) {
                tags.push(tag);
            }
        }

        if (tags.length === 0) {
            // Orphan model → shared
            modelAssignment.set(model.name, 'shared');
        } else if (tags.length === 1) {
            // Single tag reference → that tag's file
            modelAssignment.set(model.name, tags[0]!);
        } else {
            // Multi-tag reference → shared
            modelAssignment.set(model.name, 'shared');
        }
    }

    // Also check transitive: models referenced by shared models should also be shared
    // (simple one-pass — could iterate to fixed point for deep chains)
    for (const model of models) {
        if (modelAssignment.get(model.name) === 'shared') {
            const refs = new Set<string>();
            collectModelRefs(model, refs);
            for (const ref of refs) {
                if (modelNameToModel.has(ref)) {
                    const currentTag = modelAssignment.get(ref);
                    // Only promote to shared if it was assigned to a specific tag
                    // (don't override if already shared)
                    if (currentTag && currentTag !== 'shared') {
                        // Check if another tag also references this model
                        const otherTags = [...modelsByTag.entries()].filter(([t, r]) => t !== currentTag && r.has(ref)).map(([t]) => t);
                        if (otherTags.length > 0) {
                            modelAssignment.set(ref, 'shared');
                        }
                    }
                }
            }
        }
    }

    // Step 4: Build CkRootNode per tag
    const result = new Map<string, CkRootNode>();
    const allTags = new Set([...routesByTag.keys(), ...new Set(modelAssignment.values())]);

    for (const tag of allTags) {
        const tagModels = models.filter(m => modelAssignment.get(m.name) === tag);
        const tagRoutes = routesByTag.get(tag) ?? [];

        if (tagModels.length === 0 && tagRoutes.length === 0) continue;

        const filename = uniqueFilename(sanitizeFilename(tag), result);
        result.set(`${filename}.ck`, {
            kind: 'ckRoot',
            meta: tag !== 'shared' ? { area: tag } : {},
            services: {},
            models: tagModels,
            routes: tagRoutes,
            file: `${filename}.ck`,
        });
    }

    return result;
}

/**
 * Create a single CkRootNode with all models and routes.
 */
export function mergeIntoSingle(models: ModelNode[], routes: OpRouteNode[], filename: string = 'api'): CkRootNode {
    return {
        kind: 'ckRoot',
        meta: {},
        services: {},
        models,
        routes,
        file: `${filename}.ck`,
    };
}

// ─── Reference Collection ─────────────────────────────────────────────────

function collectRouteRefs(route: OpRouteNode, refs: Set<string>): void {
    if (route.params) {
        collectParamSourceRefs(route.params, refs);
    }
    for (const op of route.operations) {
        if (op.query) collectParamSourceRefs(op.query, refs);
        if (op.headers) collectParamSourceRefs(op.headers, refs);
        if (op.request) {
            for (const body of op.request.bodies) collectTypeRefs(body.bodyType, refs);
        }
        for (const resp of op.responses) {
            for (const body of resp.bodies) collectTypeRefs(body.bodyType, refs);
        }
    }
}

/**
 * Collect the model names a `params`/`query`/`headers` source refers to.
 *
 * `ParamSource` is a tagged union, and this was written against the shape it had before that:
 * a bare string, an array of params, or a type node. Only `kind: 'ref'` still worked, and only
 * by coincidence — it happens to look like a `ModelRefTypeNode`. `'params'` and `'type'` fell
 * through to `collectTypeRefs`, whose switch has neither case, so a model reached only from a
 * query or header block collected no tags at all and was filed under `shared.ck`.
 */
function collectParamSourceRefs(source: ParamSource, refs: Set<string>): void {
    switch (source.kind) {
        case 'ref':
            refs.add(source.name);
            return;
        case 'params':
            for (const param of source.nodes) collectTypeRefs(param.type, refs);
            return;
        case 'type':
            collectTypeRefs(source.node, refs);
            return;
    }
}

function collectTypeRefs(type: ContractTypeNode, refs: Set<string>): void {
    switch (type.kind) {
        case 'ref':
            refs.add(type.name);
            break;
        case 'array':
            collectTypeRefs(type.item, refs);
            break;
        case 'tuple':
            for (const item of type.items) collectTypeRefs(item, refs);
            break;
        case 'record':
            collectTypeRefs(type.key, refs);
            collectTypeRefs(type.value, refs);
            break;
        case 'union':
        case 'discriminatedUnion':
        case 'intersection':
            for (const member of type.members) collectTypeRefs(member, refs);
            break;
        case 'inlineObject':
            for (const field of type.fields) collectTypeRefs(field.type, refs);
            break;
        case 'lazy':
            collectTypeRefs(type.inner, refs);
            break;
    }
}

function collectModelRefs(model: ModelNode, refs: Set<string>): void {
    if (model.bases) for (const b of model.bases) refs.add(b);
    if (model.type) collectTypeRefs(model.type, refs);
    for (const field of model.fields) {
        collectTypeRefs(field.type, refs);
    }
}

// ─── Helpers ──────────────────────────────────────────────────────────────

/** `base`, or `base-2`, `base-3`, … when `files` already has it: a repeated name would replace the earlier file. */
function uniqueFilename(base: string, files: ReadonlyMap<string, CkRootNode>): string {
    let name = base;
    for (let i = 2; files.has(`${name}.ck`); i++) name = `${base}-${i}`;
    return name;
}

function sanitizeFilename(tag: string): string {
    return (
        tag
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '') || 'default'
    );
}
