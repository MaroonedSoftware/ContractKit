/**
 * Semantic Actions — transforms Ohm parse tree to CkRootNode AST.
 */
import type { Grammar, IterationNode } from 'ohm-js';
import type {
    CkRootNode,
    ModelNode,
    OpRouteNode,
    OpOperationNode,
    OpParamNode,
    OpRequestNode,
    OpRequestBodyNode,
    OpResponseNode,
    OpResponseBodyNode,
    OpResponseHeaderNode,
    ContractTypeNode,
    FieldDefault,
    FieldNode,
    ParamSource,
    SecurityNode,
    SecurityFields,
    ObjectMode,
    RouteModifier,
    HttpMethod,
    InlineObjectTypeNode,
    PluginValue,
    OptionsComments,
    OptionsScopeComments,
    OptionsUnquotedValues,
    McpConfigNode,
    OpBodyKey,
} from './ast.js';
import { MCP_EXCLUDE, SECURITY_NONE } from './ast.js';
import {
    buildCompoundType,
    coerceDefault,
    resolveSimpleType,
    extractNullability,
    typeNodeToParamSource,
    OBJECT_MODES,
    type TypeArg,
} from './type-builders.js';
import type { DiagnosticCollector } from './diagnostics.js';

/**
 * Normalize a parsed `type/subtype` string for storage in the AST. Mime types are
 * case-insensitive per RFC 9110, so we lowercase to give codegen and diagnostics a stable
 * comparison key. Anything matching the grammar's `mimeType` rule is accepted as-is.
 */
function normalizeContentType(raw: string): string {
    return raw.toLowerCase();
}

/** Which MCP annotation boolean each `hint:` token sets. Positive/negative pairs so hints that default to `true` in MCP (destructive, openWorld) can be turned off. */
const MCP_HINT_TOKENS: Record<string, { key: 'readOnlyHint' | 'destructiveHint' | 'idempotentHint' | 'openWorldHint'; value: boolean }> = {
    readOnly: { key: 'readOnlyHint', value: true },
    nonReadOnly: { key: 'readOnlyHint', value: false },
    idempotent: { key: 'idempotentHint', value: true },
    nonIdempotent: { key: 'idempotentHint', value: false },
    destructive: { key: 'destructiveHint', value: true },
    nonDestructive: { key: 'destructiveHint', value: false },
    openWorld: { key: 'openWorldHint', value: true },
    closedWorld: { key: 'openWorldHint', value: false },
};

/**
 * Get the line number (1-based) from an Ohm Node.
 */
function getLine(node: { source: { sourceString: string; startIdx: number } }): number {
    const contents = node.source.sourceString;
    let line = 1;
    for (let i = 0; i < node.source.startIdx; i++) {
        if (contents[i] === '\n') line++;
    }
    return line;
}

/**
 * Remove `text` from the front of a field's description, clearing the description entirely when
 * nothing else remains. Used to undo a comment being attributed to both a contract header and the
 * first field below it.
 */
function stripLeadingDescription(field: FieldNode | undefined, text: string): void {
    if (!field || field.description === undefined) return;
    if (field.description === text) {
        delete field.description;
    } else if (field.description.startsWith(text + '\n')) {
        field.description = field.description.slice(text.length + 1);
    }
}

/**
 * Transient slot for the first comment inside an inline brace object, so the field that owns the
 * brace can claim it. Keyed by symbol so it never shows up in AST output or serialization.
 */
const HEADER_COMMENT = Symbol('headerComment');
type InlineObjectWithHeader = InlineObjectTypeNode & { [HEADER_COMMENT]?: { line: number; text: string } };

/** The inline brace object a field's type ends with, if any — directly or as the last intersection member. */
function trailingInlineObject(type: ContractTypeNode | undefined): InlineObjectWithHeader | undefined {
    if (!type) return undefined;
    if (type.kind === 'inlineObject') return type as InlineObjectWithHeader;
    if (type.kind === 'intersection') {
        const last = type.members[type.members.length - 1];
        if (last?.kind === 'inlineObject') return last as InlineObjectWithHeader;
    }
    return undefined;
}

/**
 * Move a comment written on a field's opening brace onto the field itself.
 *
 * `rp: { # The relying party` reads as documentation for `rp`, but the brace object's field list
 * is what saw the comment, and it offered it to the first field *inside* the object — which
 * already had its own comment, so it was dropped. Mirrors how a `contract A: { # ...` header
 * comment is reclaimed from the field list.
 */
function claimHeaderComment(field: FieldNode): void {
    const obj = trailingInlineObject(field.type);
    if (!obj) return;
    const header = obj[HEADER_COMMENT];
    delete obj[HEADER_COMMENT];
    if (!header || header.line !== field.loc.line || field.description !== undefined) return;
    field.description = header.text;
    stripLeadingDescription(obj.fields[0], header.text);
}

/** Inverse of {@link stripLeadingDescription}, for when a doc comment outranks the body's inline one. */
function restoreLeadingDescription(field: FieldNode | undefined, text: string): void {
    if (!field) return;
    field.description = field.description === undefined ? text : `${text}\n${field.description}`;
}

/** Options sub-block result `_type` → the scope name comments above it are filed under. */
const OPTIONS_SCOPE_OF: Record<string, string> = {
    optionsRequestHeaders: 'request',
    optionsResponseHeaders: 'response',
};

/** Matches a gap between two source items that contains a blank line. */
const BLANK_LINE_RE = /\n[ \t]*\n/;

/** Operation-body item types that correspond to an emitted key, in canonical order. */
const OP_BODY_KEYS = new Set<OpBodyKey>(['name', 'service', 'sdk', 'mcp', 'signature', 'security', 'plugins', 'query', 'headers', 'request', 'responses']);

/** An options `key: value` entry as authored: the value, whether it was quoted, and any trailing comment. */
interface OptionsEntryValue {
    value: string;
    quoted: boolean;
    inline?: string;
}

/** Strip the leading `#` and one following space from a comment's source text. */
function commentText(node: { sourceString: string }): string {
    return node.sourceString.replace(/^#\s?/, '').trimEnd();
}

/** A declaration-level comment, carried with its source line so `Root` can place it. */
type CommentNode = { _ckType: 'comment'; line: number; text: string };

/** `OpRouteNode` carries no discriminant, so narrow on the model's. */
function isModelNode(node: ModelNode | OpRouteNode): node is ModelNode {
    return (node as ModelNode).kind === 'model';
}

/** Source line a node *ends* on — the line an inline trailing comment would share. */
function getEndLine(node: { source: { sourceString: string; endIdx: number } }): number {
    const contents = node.source.sourceString;
    let line = 1;
    for (let i = 0; i < node.source.endIdx; i++) {
        if (contents[i] === '\n') line++;
    }
    return line;
}

/**
 * Attach a declaration's pending comment run: the lines directly above it are its doc comment,
 * anything further up is a standalone block that keeps its own position.
 *
 * A doc comment wins over a description the body already supplied (an inline `#` on the opening
 * brace), matching the precedence the parser has always used.
 */
function finishDeclComments(result: { value: ModelNode | OpRouteNode; onDocComment?: (doc: string) => void }, pending: CommentNode[]): ModelNode | OpRouteNode {
    const node = result.value;
    if (pending.length === 0) return node;

    let docStart = pending.length;
    let expectedLine = node.loc.line - 1;
    while (docStart > 0 && pending[docStart - 1]!.line === expectedLine) {
        docStart--;
        expectedLine--;
    }

    const leading = pending.slice(0, docStart).map(c => c.text);
    const docLines = pending.slice(docStart).map(c => c.text);
    if (leading.length > 0) node.leadingComments = leading;
    if (docLines.length > 0) {
        node.description = docLines.join('\n');
        if (isModelNode(node)) node.descriptionInline = false;
        result.onDocComment?.(node.description);
    }
    return node;
}

/**
 * Collect a single inner `headers: { ... }` block from an options-level `request:` or `response:` body.
 * Multiple inner blocks are tolerated but only the first is kept; duplicates emit a warning.
 */
function collectOptionsHeaders(
    items: IterationNode,
    file: string,
    diag: DiagnosticCollector | undefined,
): OpResponseHeaderNode[] {
    let headers: OpResponseHeaderNode[] | undefined;
    for (let i = 0; i < items.numChildren; i++) {
        const child = items.child(i);
        if (child.ctorName === 'comment') continue;
        if (headers !== undefined) {
            diag?.warn(file, getLine(child), `Duplicate headers block in options`);
            continue;
        }
        headers = child.toAst(file, diag) as OpResponseHeaderNode[];
    }
    return headers ?? [];
}

/**
 * Collect the `(comment | OptionsEntry)*` body of an options `keys`/`services` sub-block into its
 * entries plus any retained comments. Leading comments (their own line before an entry) attach to
 * that entry by key; comments left after the last entry become the sub-block's trailing comments.
 * Both are preserved so the prettier printer can round-trip the block losslessly.
 */
function collectOptionsEntries(
    type: 'keys' | 'services',
    items: IterationNode,
    file: string,
    diag: DiagnosticCollector | undefined,
): { _type: 'keys' | 'services'; entries: [string, string][]; comments?: OptionsScopeComments; unquoted?: string[] } {
    const entries: [string, string][] = [];
    const leading: Record<string, string[]> = {};
    const inline: Record<string, string> = {};
    const unquoted: string[] = [];
    let pending: string[] = [];
    for (let i = 0; i < items.numChildren; i++) {
        const child = items.child(i);
        if (child.ctorName === 'comment') {
            pending.push(commentText(child));
            continue;
        }
        const entry = child.toAst(file, diag) as OptionsEntryValue & { key: string };
        if (pending.length > 0) {
            leading[entry.key] = pending;
            pending = [];
        }
        if (entry.inline !== undefined) inline[entry.key] = entry.inline;
        if (!entry.quoted) unquoted.push(entry.key);
        entries.push([entry.key, entry.value]);
    }
    const comments: OptionsScopeComments = {};
    if (Object.keys(leading).length > 0) comments.leading = leading;
    if (Object.keys(inline).length > 0) comments.inline = inline;
    if (pending.length > 0) comments.trailing = pending;
    return {
        _type: type,
        entries,
        comments: Object.keys(comments).length > 0 ? comments : undefined,
        unquoted: unquoted.length > 0 ? unquoted : undefined,
    };
}

/**
 * Build the Ohm semantics that lower a parsed `.ck` grammar tree into the typed AST
 * (`CkRootNode` and its children). Every action attaches via `toAst(file, diag)`, threading
 * the source file path and diagnostic collector through the walk. Alongside the structural
 * AST, the actions retain formatter round-trip data so the prettier plugin can reproduce the
 * source losslessly:
 *
 * - trailing comments on field lists, route bodies, and inline objects
 * - options-block comments, both inside `keys`/`services` and directly between sub-blocks
 * - comment placement: `leadingComments` for standalone blocks (separated by a blank line from
 *   the declaration below) versus `description` for a doc comment, and `descriptionInline` for
 *   which side of the header brace the author wrote it on
 * - `keyOrder` for operation body keys, so formatting never reorders a user's file
 * - `blankLineBefore` on operations and `inline` on single-line response blocks
 *
 * None of this affects codegen — consumers read the structural fields and ignore the rest — but
 * dropping any of it makes `pnpm format` silently rewrite `.ck` sources.
 */
export function createSemantics(grammar: Grammar) {
    const semantics = grammar.createSemantics();

    /** eslint-disable @typescript-eslint/no-explicit-any */
    semantics.addOperation('toAst(file,diag)', {
        // ─── Top-level ────────────────────────────────────────────────

        Root(preambleOpt, decls, _end) {
            const file = this.args.file as string;
            let meta: Record<string, string> = {};
            let services: Record<string, string> = {};
            let security: SecurityNode | undefined;
            let requestHeaders: OpResponseHeaderNode[] | undefined;
            let responseHeaders: OpResponseHeaderNode[] | undefined;
            let optionsComments: OptionsComments | undefined;
            let optionsUnquoted: OptionsUnquotedValues | undefined;

            if (preambleOpt.numChildren > 0) {
                const result = preambleOpt.child(0).toAst(file, this.args.diag);
                meta = result.meta ?? {};
                services = result.services ?? {};
                security = result.security;
                requestHeaders = result.requestHeaders;
                responseHeaders = result.responseHeaders;
                optionsComments = result.optionsComments;
                optionsUnquoted = result.optionsUnquoted;
            }

            const models: ModelNode[] = [];
            const routes: OpRouteNode[] = [];

            // Declaration-level comments arrive as items in this list, so their placement is
            // decided here rather than inside each declaration:
            //   - on the same line a declaration ended → that declaration's inline description
            //     (`contract Status: enum(a, b) # Lifecycle state`);
            //   - on the lines directly above the next declaration → its doc comment;
            //   - otherwise a standalone block, kept where the author put it;
            //   - left over at the end of the file → `root.trailingComments`.
            let pending: CommentNode[] = [];
            let previous: ModelNode | OpRouteNode | undefined;
            let previousEndLine = -1;

            for (let i = 0; i < decls.numChildren; i++) {
                const child = decls.child(i);
                const result = child.toAst(file, this.args.diag);
                if (result?._ckType === 'comment') {
                    // An inline comment can only trail the declaration it shares a line with, and
                    // only if that declaration has no description already.
                    // Only a `contract` can carry one: a route is a brace block whose printed form
                    // has no inline description slot, so a comment sharing its closing line stays
                    // a standalone comment.
                    if (result.line === previousEndLine && previous !== undefined && isModelNode(previous) && previous.description === undefined) {
                        previous.description = result.text;
                        previous.descriptionInline = true;
                    } else {
                        pending.push(result);
                    }
                    continue;
                }
                if (result?._ckType !== 'route' && result?._ckType !== 'model') continue;

                const node = finishDeclComments(result, pending);
                pending = [];
                if (result._ckType === 'route') routes.push(node as OpRouteNode);
                else models.push(node as ModelNode);
                previous = node;
                previousEndLine = getEndLine(child);
            }

            const root: CkRootNode = { kind: 'ckRoot', meta, services, security, models, routes, file };
            if (pending.length > 0) root.trailingComments = pending.map(c => c.text);
            if (requestHeaders) root.requestHeaders = requestHeaders;
            if (responseHeaders) root.responseHeaders = responseHeaders;
            if (optionsComments) root.optionsComments = optionsComments;
            if (optionsUnquoted) root.optionsUnquoted = optionsUnquoted;
            return root;
        },

        DeclItem(child) {
            if (child.ctorName === 'comment') {
                return { _ckType: 'comment', line: getLine(child), text: commentText(child) } satisfies CommentNode;
            }
            return child.toAst(this.args.file, this.args.diag);
        },

        Decl(child) {
            const file = this.args.file;
            const diag = this.args.diag;
            const result = child.toAst(file, diag);
            if (child.ctorName === 'RouteDecl') {
                return { _ckType: 'route', value: result };
            }
            // ModelDecl hands back the hook it needs when a doc comment wins over the inline
            // description its body supplied.
            return { _ckType: 'model', value: result.model, onDocComment: result.onDocComment };
        },

        // ─── Options block ───────────────────────────────────────────

        OptionsBlock(leadingNodes, _optionsKw, _lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const meta: Record<string, string> = {};
            const services: Record<string, string> = {};
            let security: SecurityNode | undefined;
            let requestHeaders: OpResponseHeaderNode[] | undefined;
            let responseHeaders: OpResponseHeaderNode[] | undefined;
            const optionsComments: OptionsComments = {};
            const optionsUnquoted: OptionsUnquotedValues = {};
            // Comments sitting directly in the options block, between its sub-blocks. Each run
            // attaches to the sub-block below it; whatever is left at the end is trailing.
            const bodyComments: OptionsScopeComments = {};
            let pending: string[] = [];
            const attachPending = (scope: string) => {
                if (pending.length === 0) return;
                bodyComments.leading = { ...bodyComments.leading, [scope]: pending };
                pending = [];
            };

            for (let i = 0; i < items.numChildren; i++) {
                const itemNode = items.child(i);
                const result = itemNode.toAst(file, diag);
                if (result._type === 'comment') {
                    pending.push(result.value as string);
                    continue;
                }
                attachPending(OPTIONS_SCOPE_OF[result._type as string] ?? (result._type as string));
                if (result._type === 'security') {
                    security = result.value;
                } else if (result._type === 'optionsRequestHeaders') {
                    if (requestHeaders !== undefined) {
                        diag?.warn(file, getLine(itemNode), `Duplicate options request block`);
                        continue;
                    }
                    requestHeaders = result.value;
                } else if (result._type === 'optionsResponseHeaders') {
                    if (responseHeaders !== undefined) {
                        diag?.warn(file, getLine(itemNode), `Duplicate options response block`);
                        continue;
                    }
                    responseHeaders = result.value;
                } else if (result.entries) {
                    for (const [key, value] of result.entries as [string, string][]) {
                        if (result._type === 'keys') meta[key] = value;
                        else if (result._type === 'services') services[key] = value;
                    }
                    if (result.comments) {
                        if (result._type === 'keys') optionsComments.keys = result.comments;
                        else if (result._type === 'services') optionsComments.services = result.comments;
                    }
                    if (result.unquoted) {
                        if (result._type === 'keys') optionsUnquoted.keys = result.unquoted;
                        else if (result._type === 'services') optionsUnquoted.services = result.unquoted;
                    }
                }
            }
            if (pending.length > 0) bodyComments.trailing = pending;
            if (Object.keys(bodyComments).length > 0) optionsComments.body = bodyComments;
            // A `#` run above the `options` keyword is a file header — kept so formatting
            // cannot delete it.
            const leadingIter = leadingNodes as IterationNode;
            if (leadingIter.numChildren > 0) {
                optionsComments.leading = [];
                for (let i = 0; i < leadingIter.numChildren; i++) optionsComments.leading.push(commentText(leadingIter.child(i)));
            }

            return {
                meta,
                services,
                security,
                requestHeaders,
                responseHeaders,
                optionsComments: Object.keys(optionsComments).length > 0 ? optionsComments : undefined,
                optionsUnquoted: Object.keys(optionsUnquoted).length > 0 ? optionsUnquoted : undefined,
            };
        },

        OptionsBodyItem(child) {
            if (child.ctorName === 'comment') {
                return { _type: 'comment', value: commentText(child) };
            }
            return child.toAst(this.args.file, this.args.diag);
        },

        OptionsKeysBlock(_keysKw, _colonOpt, _lb, items, _rb) {
            return collectOptionsEntries('keys', items as IterationNode, this.args.file, this.args.diag);
        },

        OptionsServicesBlock(_servicesKw, _colonOpt, _lb, items, _rb) {
            return collectOptionsEntries('services', items as IterationNode, this.args.file, this.args.diag);
        },

        OptionsRequestBlock(_requestKw, _colon, _lb, items, _rb) {
            const headers = collectOptionsHeaders(items as IterationNode, this.args.file, this.args.diag);
            return { _type: 'optionsRequestHeaders', value: headers };
        },

        OptionsResponseBlock(_responseKw, _colon, _lb, items, _rb) {
            const headers = collectOptionsHeaders(items as IterationNode, this.args.file, this.args.diag);
            return { _type: 'optionsResponseHeaders', value: headers };
        },

        OptionsHeadersBlock(_headersKw, _colon, _lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const headers: OpResponseHeaderNode[] = [];
            const seen = new Set<string>();
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                const header = child.toAst(file, diag) as OpResponseHeaderNode;
                const key = header.name.toLowerCase();
                if (seen.has(key)) {
                    diag?.warn(file, getLine(child), `Duplicate header '${header.name}' in options block`);
                    continue;
                }
                seen.add(key);
                headers.push(header);
            }
            return headers;
        },

        OptionsEntry(keyNode, _colon, valueNode) {
            const key = keyNode.sourceString;
            const parsed = valueNode.toAst(this.args.file, this.args.diag) as OptionsEntryValue;
            return { key, ...parsed };
        },

        // optionsEntryValue = optionsValue optionsInlineComment?
        optionsEntryValue(valueNode, commentOpt) {
            const { value, quoted } = valueNode.toAst(this.args.file, this.args.diag) as { value: string; quoted: boolean };
            const iter = commentOpt as IterationNode;
            const inline = iter.numChildren > 0 ? (iter.child(0).toAst(this.args.file, this.args.diag) as string) : undefined;
            return { value, quoted, inline };
        },

        // optionsInlineComment = (" " | "\t")+ comment
        optionsInlineComment(_ws, commentNode) {
            return commentText(commentNode);
        },

        // Both forms yield the same string; `quoted` is kept so the formatter can reproduce the
        // authored form instead of normalizing every value to the quoted one.
        optionsValue_quoted(strNode) {
            return { value: strNode.sourceString.slice(1, -1), quoted: true };
        },

        optionsValue_unquoted(rawNode) {
            return { value: rawNode.sourceString.trim(), quoted: false };
        },

        // ─── Models ──────────────────────────────────────────────────

        ModelDecl(_contractKw, prefixNode, _colon, bodyNode) {
            const file = this.args.file as string;

            const prefix = prefixNode.toAst(file, this.args.diag) as {
                name: string;
                mode?: ObjectMode;
                inputCase?: 'camel' | 'snake' | 'pascal';
                outputCase?: 'camel' | 'snake' | 'pascal';
                deprecated?: boolean;
                line: number;
            };
            const body = bodyNode.toAst(file, this.args.diag);

            const result: ModelNode = {
                kind: 'model',
                name: prefix.name,
                fields: body.fields ?? [],
                loc: { file, line: prefix.line },
            };

            if (body.bases && body.bases.length > 0) result.bases = body.bases;
            if (body.type) result.type = body.type;
            if (prefix.mode) result.mode = prefix.mode;
            if (prefix.inputCase) result.inputCase = prefix.inputCase;
            if (prefix.outputCase) result.outputCase = prefix.outputCase;
            if (prefix.deprecated) result.deprecated = true;

            // A description the body supplied — an inline `#` on the opening brace. `Root` may
            // still override it with a doc comment written above the declaration, in which case
            // `onDocComment` undoes the field-list fixup below.
            let reclaimedFrom: FieldNode | undefined;
            if (body.firstCommentText && body.firstCommentLine === prefix.line) {
                result.description = body.firstCommentText;
                result.descriptionInline = true;
                // The field list also saw this comment and offered it to the first field as a
                // leading doc comment. It belongs to the contract header, so take it back —
                // otherwise the formatter prints it twice.
                reclaimedFrom = body.firstCommentOwner;
                stripLeadingDescription(reclaimedFrom, body.firstCommentText);
            }

            const onDocComment = () => {
                // A doc comment above the declaration outranks the body's inline one, which then
                // goes back to being the first field's leading comment.
                if (reclaimedFrom !== undefined && body.firstCommentText) {
                    restoreLeadingDescription(reclaimedFrom, body.firstCommentText);
                }
            };

            // Comments left after the last field, before `}`. Drop any sitting on the header line
            // (those are an inline description on the `{`, already consumed above).
            const trailing = (body.trailingComments as Array<{ line: number; text: string }> | undefined) ?? [];
            const trailingTexts = trailing.filter(c => c.line !== prefix.line).map(c => c.text);
            if (trailingTexts.length > 0) result.trailingComments = trailingTexts;

            return { model: result, onDocComment };
        },

        ModelPrefix(modifiers, nameNode) {
            let mode: ObjectMode | undefined;
            let inputCase: 'camel' | 'snake' | 'pascal' | undefined;
            let outputCase: 'camel' | 'snake' | 'pascal' | undefined;
            let deprecated: boolean | undefined;
            for (let i = 0; i < modifiers.numChildren; i++) {
                const text = modifiers.child(i).sourceString.trim();
                if (text === 'deprecated') {
                    deprecated = true;
                } else {
                    const modeMatch = text.match(/^mode\((\w+)\)$/);
                    if (modeMatch && OBJECT_MODES.has(modeMatch[1]!)) {
                        mode = modeMatch[1] as ObjectMode;
                    } else {
                        const formatMatch = text.match(/^format\(([^)]+)\)$/);
                        if (formatMatch) {
                            const args = formatMatch[1]!;
                            const inputMatch = args.match(/(?:^|,\s*)input=(\w+)/);
                            const outputMatch = args.match(/(?:^|,\s*)output=(\w+)/);
                            if (inputMatch) inputCase = inputMatch[1] as 'camel' | 'snake' | 'pascal';
                            if (outputMatch) outputCase = outputMatch[1] as 'camel' | 'snake' | 'pascal';
                        }
                    }
                }
            }
            return {
                name: nameNode.sourceString,
                mode,
                inputCase,
                outputCase,
                deprecated,
                line: getLine(nameNode),
            };
        },

        ModelBody_inheritance(firstBaseNode, _amp, restBases, _ampLast, _lb, fieldListNode, _rb) {
            const result = fieldListNode.toAst(this.args.file, this.args.diag) as {
                fields: FieldNode[];
                firstCommentLine?: number;
                firstCommentText?: string;
                firstCommentOwner?: FieldNode;
                trailingComments?: Array<{ line: number; text: string }>;
            };
            const bases = [firstBaseNode.sourceString];
            const rest = restBases as IterationNode;
            for (let i = 0; i < rest.numChildren; i++) {
                bases.push(rest.child(i).sourceString);
            }
            return {
                bases,
                fields: result.fields,
                firstCommentLine: result.firstCommentLine,
                firstCommentText: result.firstCommentText,
                firstCommentOwner: result.firstCommentOwner,
                trailingComments: result.trailingComments,
            };
        },

        ModelBody_fields(_lb, fieldListNode, _rb) {
            const result = fieldListNode.toAst(this.args.file, this.args.diag) as {
                fields: FieldNode[];
                firstCommentLine?: number;
                firstCommentText?: string;
                firstCommentOwner?: FieldNode;
                trailingComments?: Array<{ line: number; text: string }>;
            };
            return {
                fields: result.fields,
                firstCommentLine: result.firstCommentLine,
                firstCommentText: result.firstCommentText,
                firstCommentOwner: result.firstCommentOwner,
                trailingComments: result.trailingComments,
            };
        },

        // No trailing comment here: an alias body ends at its type, and `Root` attaches a comment
        // sharing the declaration's last line. Matching it here would instead claim the standalone
        // comment on the line below, because a syntactic rule skips newlines before an optional.
        ModelBody_alias(typeExprNode) {
            const type = typeExprNode.toAst(this.args.file, this.args.diag) as ContractTypeNode;
            return { type, fields: [] };
        },

        FieldList(items) {
            const file = this.args.file as string;
            const fields: FieldNode[] = [];
            let pendingComment: string | undefined;
            // Parallel to pendingComment: the individual comment lines (with source lines) not yet
            // attached to a field. Whatever remains after the loop is trailing/orphan, kept for round-trip.
            let pendingEntries: Array<{ line: number; text: string }> = [];
            let firstCommentLine: number | undefined;
            let firstCommentText: string | undefined;
            let firstCommentOwner: FieldNode | undefined;
            // The line the previous field *ended* on, which is where its inline comment sits. A
            // field whose type wraps — `enum(\n  a,\n  b\n) # note` — ends lines below where it
            // started, and comparing against the start line filed that note as a standalone
            // comment for the next field instead.
            let lastFieldEndLine = -1;

            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') {
                    const commentLine = getLine(child);
                    const commentText = child.sourceString.replace(/^#\s?/, '').trimEnd();
                    if (fields.length > 0) {
                        const lastField = fields[fields.length - 1]!;
                        if (commentLine === lastField.loc.line || commentLine === lastFieldEndLine) {
                            lastField.description = commentText; // inline comment always wins
                            continue;
                        }
                    }
                    if (firstCommentLine === undefined) {
                        firstCommentLine = commentLine;
                        firstCommentText = commentText;
                    }
                    pendingComment = pendingComment ? pendingComment + '\n' + commentText : commentText;
                    pendingEntries.push({ line: commentLine, text: commentText });
                } else {
                    const field = child.toAst(file, this.args.diag) as FieldNode;
                    if (field) {
                        if (pendingComment && !field.description) {
                            field.description = pendingComment;
                            // Remember which field actually took the run containing the very first
                            // comment. A contract header comment (`contract A: { # ...`) is offered
                            // here first and reclaimed by `ModelDecl`; identifying the field by
                            // reference rather than by matching text avoids clobbering an unrelated
                            // field that happens to carry the same wording.
                            if (firstCommentOwner === undefined && pendingEntries.some(e => e.line === firstCommentLine)) {
                                firstCommentOwner = field;
                            }
                        }
                        fields.push(field);
                        lastFieldEndLine = getEndLine(child);
                    }
                    pendingComment = undefined;
                    pendingEntries = [];
                }
            }
            return { fields, firstCommentLine, firstCommentText, firstCommentOwner, trailingComments: pendingEntries };
        },

        FieldEntry(fieldNode, _comma) {
            return fieldNode.toAst(this.args.file, this.args.diag);
        },

        FieldDecl(nameNode, questionOpt, _colon, bodyNode) {
            const file = this.args.file as string;
            const name = nameNode.sourceString;
            const line = getLine(nameNode);
            const optional = questionOpt.sourceString === '?';
            const body = bodyNode.toAst(file, this.args.diag) as {
                type: ContractTypeNode;
                visibility: 'readonly' | 'writeonly' | 'normal';
                deprecated?: boolean;
                override?: boolean;
                default?: FieldDefault;
            };
            const { type, nullable } = extractNullability(body.type);
            const field: FieldNode = { name, optional, nullable, visibility: body.visibility, type, default: body.default, loc: { file, line } };
            if (body.deprecated) field.deprecated = true;
            if (body.override) field.override = true;
            claimHeaderComment(field);
            return field;
        },

        FieldBody(modifiersIter, typeExprNode, _eqOpt, defaultValOpt) {
            const file = this.args.file;
            const diag = this.args.diag;
            let visibility: 'readonly' | 'writeonly' | 'normal' = 'normal';
            let deprecated = false;
            let override = false;
            let visibilitySet = false;
            const modifiers = modifiersIter as IterationNode;
            for (let i = 0; i < modifiers.numChildren; i++) {
                const modNode = modifiers.child(i);
                const tag = modNode.toAst(file, diag) as 'readonly' | 'writeonly' | 'deprecated' | 'override';
                if (tag === 'readonly' || tag === 'writeonly') {
                    if (visibilitySet && visibility !== tag) {
                        diag?.error(file, getLine(modNode), `Conflicting visibility modifiers: cannot combine 'readonly' and 'writeonly'`);
                    } else if (visibilitySet) {
                        diag?.warn(file, getLine(modNode), `Duplicate '${tag}' modifier`);
                    }
                    visibility = tag;
                    visibilitySet = true;
                } else if (tag === 'deprecated') {
                    if (deprecated) diag?.warn(file, getLine(modNode), `Duplicate 'deprecated' modifier`);
                    deprecated = true;
                } else if (tag === 'override') {
                    if (override) diag?.warn(file, getLine(modNode), `Duplicate 'override' modifier`);
                    override = true;
                }
            }
            const type = typeExprNode.toAst(file, diag) as ContractTypeNode;
            let defaultVal: FieldDefault | undefined;
            if ((defaultValOpt as IterationNode).numChildren > 0) {
                const defaultNode = (defaultValOpt as IterationNode).child(0);
                const report = (message: string) => diag?.error(file, getLine(defaultNode), message);
                defaultVal = coerceDefault(type, defaultNode.toAst(file, diag), defaultNode.sourceString, report);
            }
            return { type, visibility, deprecated, override, default: defaultVal };
        },

        fieldModifier_readonly(_kw) {
            return 'readonly';
        },

        fieldModifier_writeonly(_kw) {
            return 'writeonly';
        },

        fieldModifier_deprecated(_kw) {
            return 'deprecated';
        },

        fieldModifier_override(_kw) {
            return 'override';
        },

        // ─── Type Expressions ────────────────────────────────────────

        TypeExpression(_leadPipeOpt, firstNode, _pipes, restNodes) {
            const file = this.args.file;
            const first = firstNode.toAst(file, this.args.diag) as ContractTypeNode;
            const rest: ContractTypeNode[] = [];
            for (let i = 0; i < restNodes.numChildren; i++) {
                rest.push(restNodes.child(i).toAst(file, this.args.diag));
            }
            if (rest.length === 0) return first;
            return { kind: 'union', members: [first, ...rest] } as ContractTypeNode;
        },

        IntersectionExpr(firstNode, _amps, restNodes) {
            const file = this.args.file;
            const first = firstNode.toAst(file, this.args.diag) as ContractTypeNode;
            const rest: ContractTypeNode[] = [];
            for (let i = 0; i < restNodes.numChildren; i++) {
                rest.push(restNodes.child(i).toAst(file, this.args.diag));
            }
            if (rest.length === 0) return first;
            return { kind: 'intersection', members: [first, ...rest] } as ContractTypeNode;
        },

        SingleType_modedObject(modeNode, objNode) {
            const modeText = modeNode.sourceString.trim();
            const m = modeText.match(/^mode\((\w+)\)$/);
            const mode = (m ? m[1] : modeText) as ObjectMode;
            const obj = objNode.toAst(this.args.file, this.args.diag) as InlineObjectTypeNode;
            return { ...obj, mode };
        },

        SingleType_bareObject(objNode) {
            return objNode.toAst(this.args.file, this.args.diag);
        },

        SingleType_withArgs(nameNode, _lp, argsNode, _rp) {
            const name = nameNode.sourceString;
            const args = argsNode.toAst(this.args.file, this.args.diag) as TypeArg[];
            return buildCompoundType(name, args, message => this.args.diag?.error(this.args.file, getLine(this), message));
        },

        SingleType_simple(nameNode) {
            return resolveSimpleType(nameNode.sourceString);
        },

        TypeArgs(listNode) {
            return listNode.toAst(this.args.file, this.args.diag);
        },

        TypeArg_keyValue(keyNode, _eq, valNode) {
            const value = valNode.toAst(this.args.file, this.args.diag);
            // Keep a number's digits as written: `bigint` and `decimal` bounds must not see the float.
            if (typeof value === 'number') return { key: keyNode.sourceString, value, source: valNode.sourceString };
            return { key: keyNode.sourceString, value };
        },
        TypeArg_string(node) {
            return { type: 'string', value: node.sourceString.slice(1, -1) };
        },
        TypeArg_number(node) {
            return { type: 'number', value: Number(node.sourceString) };
        },
        TypeArg_boolean(node) {
            return { type: 'boolean', value: node.sourceString === 'true' };
        },
        TypeArg_type(node) {
            return { type: 'type', value: node.toAst(this.args.file, this.args.diag) };
        },

        ArgValue_regex(node) {
            return node.sourceString.slice(1, -1);
        },
        ArgValue_ident(node) {
            return node.sourceString;
        },
        ArgValue_number(node) {
            return Number(node.sourceString);
        },
        ArgValue_string(node) {
            return node.sourceString.slice(1, -1);
        },
        ArgValue_boolean(node) {
            return node.sourceString === 'true';
        },

        InlineBraceObject(_lb, fieldsNode, _rb) {
            const result = fieldsNode.toAst(this.args.file, this.args.diag) as {
                fields: FieldNode[];
                firstCommentLine?: number;
                firstCommentText?: string;
                trailingComments?: string[];
            };
            const node: InlineObjectTypeNode = { kind: 'inlineObject', fields: result.fields };
            if (result.trailingComments && result.trailingComments.length > 0) node.trailingComments = result.trailingComments;
            // Carried so the enclosing field can claim a comment written on its own `{` line
            // (`rp: { # The relying party`). Consumed and removed by `claimHeaderComment`.
            if (result.firstCommentText !== undefined) {
                (node as InlineObjectWithHeader)[HEADER_COMMENT] = { line: result.firstCommentLine!, text: result.firstCommentText };
            }
            return node;
        },

        InlineFieldList(items) {
            const file = this.args.file;
            const fields: FieldNode[] = [];
            let pendingComment: string | undefined;
            // Parallel to pendingComment: comment lines not yet attached to a field.
            // Whatever remains after the loop is trailing/orphan, kept for round-trip.
            let pendingEntries: string[] = [];
            let firstCommentLine: number | undefined;
            let firstCommentText: string | undefined;
            let lastFieldEndLine = -1;
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') {
                    const commentLine = getLine(child);
                    const commentText = child.sourceString.replace(/^#\s?/, '').trimEnd();
                    if (fields.length > 0) {
                        const lastField = fields[fields.length - 1]!;
                        if (commentLine === lastField.loc.line || commentLine === lastFieldEndLine) {
                            lastField.description = commentText; // inline comment always wins
                            continue;
                        }
                    }
                    if (firstCommentLine === undefined) {
                        firstCommentLine = commentLine;
                        firstCommentText = commentText;
                    }
                    pendingComment = pendingComment ? pendingComment + '\n' + commentText : commentText;
                    pendingEntries.push(commentText);
                } else {
                    const field = child.toAst(file, this.args.diag) as FieldNode;
                    if (field) {
                        if (pendingComment && !field.description) field.description = pendingComment;
                        fields.push(field);
                        lastFieldEndLine = getEndLine(child);
                    }
                    pendingComment = undefined;
                    pendingEntries = [];
                }
            }
            return { fields, firstCommentLine, firstCommentText, trailingComments: pendingEntries };
        },

        InlineFieldEntry(fieldNode, _comma) {
            return fieldNode.toAst(this.args.file, this.args.diag);
        },

        InlineField(nameNode, questionOpt, _colon, bodyNode) {
            const file = this.args.file as string;
            const name = nameNode.sourceString;
            const line = getLine(nameNode);
            const optional = questionOpt.sourceString === '?';
            const body = bodyNode.toAst(file, this.args.diag) as {
                type: ContractTypeNode;
                visibility: 'readonly' | 'writeonly' | 'normal';
                deprecated?: boolean;
                override?: boolean;
                default?: FieldDefault;
            };
            const { type, nullable } = extractNullability(body.type);
            const field: FieldNode = { name, optional, nullable, visibility: body.visibility, type, default: body.default, loc: { file, line } };
            if (body.deprecated) field.deprecated = true;
            if (body.override) field.override = true;
            claimHeaderComment(field);
            return field;
        },

        DefaultValue(node) {
            return node.toAst(this.args.file, this.args.diag);
        },

        // ─── Routes ───────────────────────────────────────────────────

        // RouteDecl = operationKwCall RoutePath ":" "{" RouteBody "}"
        RouteDecl(operationKwCallNode, routePathNode, _colon, _lb, routeBodyNode, _rb) {
            const file = this.args.file as string;
            const diag = this.args.diag as DiagnosticCollector;

            const path = routePathNode.toAst(file, diag) as string;
            const line = getLine(routePathNode);

            const kwText = operationKwCallNode.sourceString.trim();
            const modMatch = kwText.match(/^operation\((\w+)\)$/);
            const modifiers: RouteModifier[] = modMatch ? [modMatch[1] as RouteModifier] : [];

            const routeBody = routeBodyNode.toAst(file, diag) as {
                params?: ParamSource;
                paramsMode?: ObjectMode;
                security?: SecurityNode;
                operations: OpOperationNode[];
                trailingComments?: string[];
            };

            const route: OpRouteNode = {
                path,
                params: routeBody.params,
                paramsMode: routeBody.paramsMode,
                security: routeBody.security,
                operations: routeBody.operations,
                modifiers: modifiers.length > 0 ? modifiers : undefined,
                loc: { file, line },
            } as OpRouteNode;
            if (routeBody.trailingComments && routeBody.trailingComments.length > 0) {
                route.trailingComments = routeBody.trailingComments;
            }
            return route;
        },

        RoutePath(segments) {
            const parts: string[] = [];
            for (let i = 0; i < segments.numChildren; i++) {
                parts.push(segments.child(i).toAst(this.args.file, this.args.diag));
            }
            return parts.join('');
        },

        PathSegment_param(_slash, _lb, nameNode, _rb) {
            return '/{' + nameNode.sourceString + '}';
        },

        PathSegment_literal(_slash, nameNode) {
            return '/' + nameNode.sourceString;
        },

        // ─── Route Body ───────────────────────────────────────────────

        RouteBody(items) {
            const file = this.args.file;
            const diag = this.args.diag;
            let params: ParamSource | undefined;
            let paramsMode: ObjectMode | undefined;
            let security: SecurityNode | undefined;
            const operations: OpOperationNode[] = [];
            let pendingComment: string | undefined;
            // Parallel to pendingComment: comment lines not yet attached to an operation.
            // Whatever remains after the loop is trailing/orphan, kept for round-trip.
            let pendingEntries: string[] = [];

            // Start of the route body, used to spot a blank line before the very first item.
            let prevEnd = items.source.startIdx;
            // A comment run belongs to the operation below it, so the spacing that matters is the
            // gap above the *first* comment of the run, not the one just above the method line.
            let pendingBlank: boolean | undefined;

            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                const gap = items.source.sourceString.slice(prevEnd, child.source.startIdx);
                prevEnd = child.source.endIdx;
                const result = child.toAst(file, diag);
                if (result === null || result === undefined) continue;
                if (result._type === 'comment') {
                    const text = result.value as string;
                    if (pendingComment === undefined) pendingBlank = BLANK_LINE_RE.test(gap);
                    pendingComment = pendingComment ? pendingComment + '\n' + text : text;
                    pendingEntries.push(text);
                    continue;
                }
                if (result._type === 'params') {
                    params = result.source;
                    paramsMode = result.mode;
                } else if (result._type === 'security') {
                    security = result.value;
                } else if (result._type === 'operation') {
                    const op = result.value as OpOperationNode;
                    if (pendingComment && !op.description) {
                        op.description = pendingComment;
                        op.descriptionInline = false;
                    } else if (pendingEntries.length > 0) {
                        // The verb already carries an inline doc comment, so the run above it is
                        // separate prose — usually why this verb overrides the file's security
                        // floor. Keep it rather than letting the inline comment win outright.
                        op.leadingComments = [...(op.leadingComments ?? []), ...pendingEntries];
                    }
                    if (pendingBlank ?? BLANK_LINE_RE.test(gap)) op.blankLineBefore = true;
                    operations.push(op);
                }
                pendingComment = undefined;
                pendingBlank = undefined;
                pendingEntries = [];
            }

            return { params, paramsMode, security, operations, trailingComments: pendingEntries };
        },

        RouteBodyItem(child) {
            if (child.ctorName === 'comment') {
                return { _type: 'comment', value: child.sourceString.replace(/^#\s?/, '').trimEnd() };
            }
            return child.toAst(this.args.file, this.args.diag);
        },

        // ─── Params Block ─────────────────────────────────────────────

        ParamsBlock(modeOpt, _paramsKw, _colon, bodyNode) {
            let mode: ObjectMode | undefined;
            if (modeOpt.numChildren > 0) {
                const modeText = modeOpt.child(0).sourceString.trim();
                const m = modeText.match(/^mode\((\w+)\)$/);
                mode = (m ? m[1] : modeText) as ObjectMode;
            }
            const body = bodyNode.toAst(this.args.file, this.args.diag);
            return { _type: 'params', source: body.source, mode };
        },

        ParamsBody_inline(_lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const params: OpParamNode[] = [];
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                params.push(child.toAst(file, diag));
            }
            return { source: { kind: 'params' as const, nodes: params } };
        },

        ParamsBody_ref(identNode) {
            return { source: { kind: 'ref' as const, name: identNode.sourceString } };
        },

        ParamDecl(nameNode, _colon, typeNode, commentOpt) {
            const file = this.args.file as string;
            const diag = this.args.diag;
            const name = nameNode.sourceString;
            const line = getLine(nameNode);

            const rawType = typeNode.toAst(file, diag) as ContractTypeNode;
            const { type, nullable } = extractNullability(rawType);

            let description: string | undefined;
            if ((commentOpt as IterationNode).numChildren > 0) {
                description = (commentOpt as IterationNode).child(0).sourceString.replace(/^#\s?/, '').trimEnd();
            }

            return {
                name,
                optional: false,
                nullable,
                type,
                description,
                loc: { file, line },
            } as OpParamNode;
        },

        // ─── HTTP Operations ──────────────────────────────────────────

        HttpOperation(commentNodes, httpMethodCallNode, _colon, _lb, inlineCommentOpt, bodyNode, _rb) {
            const file = this.args.file as string;
            const diag = this.args.diag as DiagnosticCollector;

            const comments = [];
            for (let i = 0; i < commentNodes.numChildren; i++) {
                comments.push(commentNodes.child(i));
            }
            // The grammar's `"{" comment?` is a syntactic rule, so it skips newlines too: it takes the
            // first comment anywhere after the brace, not only one on the brace's own line. Only a
            // comment on that line is inline; one below it opens the body, and is read further down.
            const afterBrace = (inlineCommentOpt as IterationNode).numChildren > 0 ? (inlineCommentOpt as IterationNode).child(0) : undefined;
            const onBraceLine = afterBrace !== undefined && getLine(afterBrace) === getLine(_lb);
            const inlineComment = afterBrace !== undefined && onBraceLine ? commentText(afterBrace) : undefined;
            let description = inlineComment ?? (comments.length > 0 ? comments.map(commentText).join('\n') : undefined);

            const methodText = httpMethodCallNode.sourceString.trim();
            const modMatch = methodText.match(/\((\w+)\)$/);
            const method = methodText.replace(/\(\w+\)$/, '').trim() as HttpMethod;
            const line = getLine(httpMethodCallNode);

            const modifiers: RouteModifier[] = modMatch ? [modMatch[1] as RouteModifier] : [];

            const body = bodyNode.toAst(file, diag) as {
                name?: string;
                service?: string;
                sdk?: string;
                mcp?: boolean | typeof MCP_EXCLUDE | McpConfigNode;
                signature?: string;
                signatureDescription?: string;
                signaturePolicy?: string;
                query?: ParamSource;
                queryMode?: ObjectMode;
                headers?: ParamSource;
                headersMode?: ObjectMode;
                requestHeadersOptOut?: boolean;
                request?: OpRequestNode;
                responses: OpResponseNode[];
                security?: SecurityNode;
                plugins?: Record<string, PluginValue>;
                keyOrder?: OpBodyKey[];
                bodyLeadingComments?: Partial<Record<OpBodyKey, string[]>>;
                bodyTrailingComments?: string[];
            };

            // A comment run opening the body is the operation's doc comment, all of it. The body filed
            // every line after the first as prose above its first key, which cut a three-line
            // description down to its first line in every generated SDK and OpenAPI document.
            let descriptionInBody = false;
            if (afterBrace !== undefined && !onBraceLine) {
                const first = body.keyOrder?.[0];
                const run = first !== undefined ? body.bodyLeadingComments?.[first] : body.bodyTrailingComments;
                description = [commentText(afterBrace), ...(run ?? [])].join('\n');
                descriptionInBody = true;
                if (first !== undefined && body.bodyLeadingComments) {
                    delete body.bodyLeadingComments[first];
                    if (Object.keys(body.bodyLeadingComments).length === 0) body.bodyLeadingComments = undefined;
                } else {
                    body.bodyTrailingComments = undefined;
                }
            }

            const op: OpOperationNode = {
                method,
                ...body,
                modifiers: modifiers.length > 0 ? modifiers : undefined,
                description,
                loc: { file, line },
            };
            if (description !== undefined) op.descriptionInline = inlineComment !== undefined;
            if (descriptionInBody) op.descriptionInBody = true;

            return { _type: 'operation', value: op };
        },

        // ─── Operation Body ───────────────────────────────────────────

        OperationBody(items) {
            const file = this.args.file;
            const diag = this.args.diag;
            let name: string | undefined;
            let service: string | undefined;
            let sdk: string | undefined;
            let mcp: boolean | typeof MCP_EXCLUDE | McpConfigNode | undefined;
            let signature: string | undefined;
            let signatureDescription: string | undefined;
            let signaturePolicy: string | undefined;
            let query: ParamSource | undefined;
            let queryMode: ObjectMode | undefined;
            let headers: ParamSource | undefined;
            let headersMode: ObjectMode | undefined;
            let requestHeadersOptOut: boolean | undefined;
            let request: OpRequestNode | undefined;
            let responses: OpResponseNode[] = [];
            let responsesTrailingComments: string[] | undefined;
            let security: SecurityNode | undefined;
            let plugins: Record<string, PluginValue> | undefined;
            // Source order of the body keys, so the formatter can re-emit them as the user wrote them.
            const keyOrder: OpBodyKey[] = [];
            // Standalone comments between body keys, held until the key they belong above shows up.
            let bodyLeadingComments: Partial<Record<OpBodyKey, string[]>> | undefined;
            let bodyTrailingComments: string[] | undefined;
            let pendingComments: string[] = [];

            for (let i = 0; i < items.numChildren; i++) {
                const item = items.child(i).toAst(file, diag);
                if (!item) continue;
                if (item._type === 'comment') {
                    pendingComments.push(item.text);
                    continue;
                }
                if (OP_BODY_KEYS.has(item._type) && !keyOrder.includes(item._type)) keyOrder.push(item._type);
                if (pendingComments.length > 0) {
                    if (OP_BODY_KEYS.has(item._type)) {
                        bodyLeadingComments ??= {};
                        const key = item._type as OpBodyKey;
                        bodyLeadingComments[key] = [...(bodyLeadingComments[key] ?? []), ...pendingComments];
                    } else {
                        // Not a recorded key, so there is nothing to hang the run on; keep it as a
                        // trailing run rather than losing it.
                        bodyTrailingComments = [...(bodyTrailingComments ?? []), ...pendingComments];
                    }
                    pendingComments = [];
                }
                switch (item._type) {
                    case 'name':
                        name = item.value;
                        break;
                    case 'service':
                        service = item.value;
                        break;
                    case 'sdk':
                        sdk = item.value;
                        break;
                    case 'mcp':
                        mcp = item.value;
                        break;
                    case 'signature':
                        signature = item.value;
                        signatureDescription = item.description;
                        signaturePolicy = item.policy;
                        break;
                    case 'query':
                        query = item.source;
                        queryMode = item.mode;
                        break;
                    case 'headers':
                        if (item.optOut) {
                            requestHeadersOptOut = true;
                        } else {
                            headers = item.source;
                            headersMode = item.mode;
                        }
                        break;
                    case 'request':
                        request = item.value;
                        break;
                    case 'responses':
                        responses = item.value;
                        responsesTrailingComments = item.trailingComments;
                        break;
                    case 'security':
                        security = item.value;
                        break;
                    case 'plugins':
                        plugins = item.value;
                        break;
                }
            }

            // Whatever is still pending sits after the last key, before the closing brace.
            if (pendingComments.length > 0) bodyTrailingComments = [...(bodyTrailingComments ?? []), ...pendingComments];

            return { name, service, sdk, mcp, signature, signatureDescription, signaturePolicy, query, queryMode, headers, headersMode, requestHeadersOptOut, request, responses, responsesTrailingComments, security, plugins, keyOrder, bodyLeadingComments, bodyTrailingComments };
        },

        OperationBodyItem(child) {
            // Surfaced as a node rather than dropped so `OperationBody` can attach it to the key
            // it precedes; returning null here is what used to delete it.
            if (child.ctorName === 'comment') return { _type: 'comment', text: commentText(child) };
            return child.toAst(this.args.file, this.args.diag);
        },

        // ─── Service & SDK ────────────────────────────────────────────

        NameDecl(_nameKw, _colon, textNode) {
            return { _type: 'name', value: textNode.sourceString.trim() };
        },

        ServiceDecl(_serviceKw, _colon, identNode) {
            return { _type: 'service', value: identNode.sourceString };
        },

        SdkDecl(_sdkKw, _colon, identNode) {
            return { _type: 'sdk', value: identNode.sourceString };
        },

        // ─── MCP ──────────────────────────────────────────────────────

        McpDecl_bool(_mcpKw, _colon, boolNode) {
            return { _type: 'mcp', value: boolNode.toAst(this.args.file, this.args.diag) as boolean };
        },

        McpDecl_exclude(_mcpKw, _colon, _excludeKw) {
            return { _type: 'mcp', value: MCP_EXCLUDE };
        },

        McpDecl_block(mcpKwNode, _colon, _lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const node: McpConfigNode = { loc: { file, line: getLine(mcpKwNode) } };
            const seenKeys = new Set<string>();
            // Track which boolean each hint token targets, to catch conflicts (e.g. `readOnly` + `nonReadOnly`) and duplicates.
            const seenHintTargets = new Map<string, string>();

            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                const field = child.toAst(file, diag) as { key: string; valueKind: 'string' | 'hintList'; value: string | string[]; line: number };

                if (seenKeys.has(field.key)) {
                    diag?.error(file, field.line, `Duplicate mcp setting '${field.key}'`);
                    continue;
                }
                seenKeys.add(field.key);

                if (field.key === 'name' || field.key === 'title' || field.key === 'description') {
                    if (field.valueKind !== 'string') {
                        diag?.error(file, field.line, `mcp setting '${field.key}' expects a quoted string`);
                        continue;
                    }
                    node[field.key] = field.value as string;
                } else if (field.key === 'ui') {
                    if (field.valueKind !== 'string') {
                        diag?.error(file, field.line, `mcp setting 'ui' expects a quoted ui:// URI, e.g. \`ui: "ui://app/view"\``);
                        continue;
                    }
                    const uri = field.value as string;
                    // MCP Apps hosts only render `ui://` resources, and ServerKit's `withMcpUi` throws on
                    // anything else at boot, so refuse it here, where the line number is known.
                    if (!/^ui:\/\/\S+$/.test(uri)) {
                        diag?.error(file, field.line, `mcp setting 'ui' must be a ui:// URI, got '${uri}'`);
                        continue;
                    }
                    node.ui = uri;
                } else if (field.key === 'confirm' || field.key === 'list') {
                    // `true` and `false` arrive as a one-token identifier list: the field grammar has no
                    // boolean form, and adding one would make `hint: true` ambiguous.
                    const tokens = field.valueKind === 'hintList' ? (field.value as string[]) : [];
                    if (tokens.length !== 1 || (tokens[0] !== 'true' && tokens[0] !== 'false')) {
                        const example = field.key === 'list' ? 'list: false' : 'confirm: true';
                        diag?.error(file, field.line, `mcp setting '${field.key}' expects true or false, e.g. \`${example}\``);
                        continue;
                    }
                    node[field.key] = tokens[0] === 'true';
                } else if (field.key === 'hint') {
                    if (field.valueKind !== 'hintList') {
                        diag?.error(file, field.line, `mcp 'hint' expects a comma-separated token list, e.g. \`hint: readOnly, nonDestructive\``);
                        continue;
                    }
                    for (const token of field.value as string[]) {
                        const mapping = MCP_HINT_TOKENS[token];
                        if (!mapping) {
                            diag?.error(file, field.line, `Unknown mcp hint '${token}'`);
                            continue;
                        }
                        const prior = seenHintTargets.get(mapping.key);
                        if (prior !== undefined) {
                            diag?.error(file, field.line, `Conflicting or duplicate mcp hint '${token}' (already set via '${prior}')`);
                            continue;
                        }
                        seenHintTargets.set(mapping.key, token);
                        node[mapping.key] = mapping.value;
                    }
                } else {
                    diag?.error(file, field.line, `Unknown mcp setting '${field.key}'`);
                }
            }

            return { _type: 'mcp', value: node };
        },

        McpField(identNode, _colon, valueNode, _commentOpt) {
            const v = valueNode.toAst(this.args.file, this.args.diag) as { kind: 'string'; value: string } | { kind: 'hintList'; tokens: string[] };
            return {
                key: identNode.sourceString,
                valueKind: v.kind,
                value: v.kind === 'string' ? v.value : v.tokens,
                line: getLine(identNode),
            };
        },

        McpFieldValue_string(strNode) {
            return { kind: 'string', value: strNode.toAst(this.args.file, this.args.diag) as string };
        },

        McpFieldValue_hintList(listNode) {
            return { kind: 'hintList', tokens: listNode.toAst(this.args.file, this.args.diag) as string[] };
        },

        SignatureDecl_bare(_signatureKw, _colon, valueNode) {
            const raw = valueNode.sourceString;
            // Strip quotes if present
            const value = raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw;
            return { _type: 'signature', value, description: undefined, policy: undefined };
        },

        SignatureDecl_block(_signatureKw, _colon, blockNode) {
            const block = blockNode.toAst(this.args.file, this.args.diag) as {
                options?: string;
                optionsDescription?: string;
                policy?: string;
            };
            return { _type: 'signature', value: block.options, description: block.optionsDescription, policy: block.policy };
        },

        SignatureBlock(_lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const result: { options?: string; optionsDescription?: string; policy?: string } = {};
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                const field = child.toAst(file, diag);
                if (field._type === 'signatureOptions') {
                    result.options = field.value;
                    if (field.description) result.optionsDescription = field.description;
                } else if (field._type === 'signaturePolicy') {
                    result.policy = field.value;
                }
            }
            return result;
        },

        SignatureField(child) {
            return child.toAst(this.args.file, this.args.diag);
        },

        SignatureOptionsLine(_optionsKw, _colon, valueNode, commentOpt) {
            const raw = valueNode.sourceString;
            const value = raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw;
            let description: string | undefined;
            if ((commentOpt as IterationNode).numChildren > 0) {
                description = (commentOpt as IterationNode).child(0).sourceString.replace(/^#\s?/, '').trimEnd();
            }
            return { _type: 'signatureOptions', value, description };
        },

        SignaturePolicyLine(_policyKw, _colon, identNode, _commentOpt) {
            return { _type: 'signaturePolicy', value: identNode.sourceString };
        },

        // ─── Query & Headers ──────────────────────────────────────────

        QueryBlock(modeOpt, _queryKw, _colon, typeExprNode) {
            let mode: ObjectMode | undefined;
            if (modeOpt.numChildren > 0) {
                const modeText = modeOpt.child(0).sourceString.trim();
                const m = modeText.match(/^mode\((\w+)\)$/);
                mode = (m ? m[1] : modeText) as ObjectMode;
            }
            const typeNode = typeExprNode.toAst(this.args.file, this.args.diag) as ContractTypeNode;
            return { _type: 'query', source: typeNodeToParamSource(typeNode), mode };
        },

        HeadersBlock_none(_headersKw, _colon, _noneKw) {
            return { _type: 'headers', optOut: true };
        },

        HeadersBlock_type(modeOpt, _headersKw, _colon, typeExprNode) {
            let mode: ObjectMode | undefined;
            if (modeOpt.numChildren > 0) {
                const modeText = modeOpt.child(0).sourceString.trim();
                const m = modeText.match(/^mode\((\w+)\)$/);
                mode = (m ? m[1] : modeText) as ObjectMode;
            }
            const typeNode = typeExprNode.toAst(this.args.file, this.args.diag) as ContractTypeNode;
            return { _type: 'headers', source: typeNodeToParamSource(typeNode), mode };
        },

        // ─── Request & Response ───────────────────────────────────────

        RequestBlock(_requestKw, _colon, _lb, items, _rb) {
            const file = this.args.file as string;
            const diag = this.args.diag as DiagnosticCollector | undefined;
            const bodies: OpRequestBodyNode[] = [];
            const seen = new Map<string, number>();
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                const raw = child.toAst(file, diag) as { contentType: string; bodyType: ContractTypeNode };
                const ct = normalizeContentType(raw.contentType);
                if (seen.has(ct)) {
                    diag?.warn(file, getLine(child), `Duplicate request content type '${ct}'`);
                    continue;
                }
                seen.set(ct, i);
                bodies.push({ contentType: ct, bodyType: raw.bodyType });
            }
            return { _type: 'request', value: { bodies } as OpRequestNode };
        },

        ResponseBlock(_responseKw, _colon, _lb, items, _rb) {
            const responses: OpResponseNode[] = [];
            // A comment run attaches to the status code it precedes; anything left over sat
            // before the closing brace. Dropping either silently deletes the author's notes on
            // `pnpm format`, which is the one thing the formatter must never do.
            let pending: string[] = [];
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') {
                    pending.push(commentText(child));
                    continue;
                }
                const node = child.toAst(this.args.file, this.args.diag) as OpResponseNode;
                if (pending.length > 0) {
                    node.leadingComments = pending;
                    pending = [];
                }
                responses.push(node);
            }
            return { _type: 'responses', value: responses, trailingComments: pending.length > 0 ? pending : undefined };
        },

        // StatusCodeBlock = statusCodeCall ":" ("{" StatusCodeBodyItem* "}")?
        // The optional inline group desugars to three IterationNodes for its children.
        // Total: codeNode, _colon, _lbOpt, itemsOpt, _rbOpt = 5
        StatusCodeBlock(codeNode, _colon, _lbOpt, itemsOpt, _rbOpt) {
            const file = this.args.file;
            const diag = this.args.diag;
            // `statusCodeCall` is lexical, so its source is `404` or `404(documented)` with no
            // interior whitespace — read the modifiers off it the way HttpOperation does.
            const callText = codeNode.sourceString;
            const statusCode = parseInt(callText, 10);
            const modMatch = /\(([^)]*)\)$/.exec(callText);
            const modifiers = modMatch ? modMatch[1]!.split(',').map(m => m.trim()) : [];
            const bodies: OpResponseBodyNode[] = [];
            let headers: OpResponseHeaderNode[] | undefined;
            let headersOptOut: boolean | undefined;
            let sawResponseHeaders = false;

            // ("{" StatusCodeBodyItem* "}")? desugars so that itemsOpt is the *outer* `?` wrapper
            // around the StatusCodeBodyItem* iteration; child(0) is the inner iteration when present.
            const outer = itemsOpt as IterationNode;
            const items = outer.numChildren > 0 ? (outer.child(0) as IterationNode) : null;
            // A comment run attaches to whichever item it precedes; leftovers sat before the
            // closing brace. Each is kept so formatting cannot delete an author's note.
            let pending: string[] = [];
            let headersLeadingComments: string[] | undefined;
            for (let i = 0; items && i < items.numChildren; i++) {
                const itemNode = items.child(i);
                // `StatusCodeBodyItem` wraps its alternation, so the comment is one level down.
                const isComment = itemNode.ctorName === 'comment' || (itemNode.numChildren === 1 && itemNode.child(0).ctorName === 'comment');
                if (isComment) {
                    pending.push(commentText(itemNode));
                    continue;
                }
                const item = itemNode.toAst(file, diag);
                if (!item) continue;
                if (item._type === 'responseHeaders') {
                    if (sawResponseHeaders) {
                        diag?.warn(file, getLine(itemNode), `Duplicate response headers block for status ${statusCode}`);
                        continue;
                    }
                    sawResponseHeaders = true;
                    if (pending.length > 0) {
                        headersLeadingComments = pending;
                        pending = [];
                    }
                    if (item.optOut) {
                        headersOptOut = true;
                    } else {
                        headers = item.value;
                    }
                } else if (item.contentType !== undefined && item.bodyType !== undefined) {
                    // Several mimes per status are allowed — the service picks one at runtime.
                    // Only a repeat of the same mime is a mistake.
                    const contentType = normalizeContentType(item.contentType);
                    if (bodies.some(b => b.contentType === contentType)) {
                        diag?.warn(file, getLine(itemNode), `Duplicate response body for '${contentType}' on status ${statusCode}`);
                        continue;
                    }
                    const body: OpResponseBodyNode = { contentType, bodyType: item.bodyType };
                    if (pending.length > 0) {
                        body.leadingComments = pending;
                        pending = [];
                    }
                    bodies.push(body);
                }
            }

            const result: OpResponseNode = { statusCode, bodies };
            if (headersLeadingComments) result.headersLeadingComments = headersLeadingComments;
            if (pending.length > 0) result.trailingComments = pending;
            // `200: { application/json: Pet }` on one line stays on one line.
            if (!this.sourceString.includes('\n')) result.inline = true;
            // An empty block (`304: {}`) is how a bodyless status says the service returns it,
            // so the presence of the braces is meaningful and cannot be normalized away.
            if (outer.numChildren > 0) result.hasBlock = true;
            if (modifiers.includes('documented')) result.emit = 'documented';
            if (headers) result.headers = headers;
            if (headersOptOut) result.headersOptOut = true;
            return result;
        },

        StatusCodeBodyItem(child) {
            if (child.ctorName === 'comment') return null;
            return child.toAst(this.args.file, this.args.diag);
        },

        ContentTypeLine(mimeNode, _colon, typeExprNode) {
            const contentType = mimeNode.sourceString;
            const bodyType = typeExprNode.toAst(this.args.file, this.args.diag) as ContractTypeNode;
            return { contentType, bodyType };
        },

        ResponseHeadersBlock_none(_headersKw, _colon, _noneKw) {
            return { _type: 'responseHeaders', optOut: true };
        },

        ResponseHeadersBlock_fields(_headersKw, _colon, _lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const headers: OpResponseHeaderNode[] = [];
            const seen = new Set<string>();
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                const header = child.toAst(file, diag) as OpResponseHeaderNode;
                const key = header.name.toLowerCase();
                if (seen.has(key)) {
                    diag?.warn(file, getLine(child), `Duplicate response header '${header.name}'`);
                    continue;
                }
                seen.add(key);
                headers.push(header);
            }
            return { _type: 'responseHeaders', value: headers };
        },

        ResponseHeaderField(nameNode, optMark, _colon, typeExprNode, inlineCommentOpt) {
            const file = this.args.file;
            const diag = this.args.diag;
            const name = nameNode.sourceString;
            const optional = (optMark as IterationNode).numChildren > 0;
            const type = typeExprNode.toAst(file, diag) as ContractTypeNode;
            const inline = inlineCommentOpt as IterationNode;
            const description =
                inline.numChildren > 0 ? inline.child(0).sourceString.replace(/^#\s?/, '').trimEnd() : undefined;
            return { name, optional, type, description } as OpResponseHeaderNode;
        },

        // ─── Security ─────────────────────────────────────────────────

        SecurityBlock(_securityKw, _colon, bodyNode) {
            return { _type: 'security', value: bodyNode.toAst(this.args.file, this.args.diag) };
        },

        SecurityBody_none(_noneKw) {
            return SECURITY_NONE;
        },

        SecurityBody_fields(_lb, items, _rb) {
            const file = this.args.file as string;
            const fields: SecurityFields = { loc: { file, line: getLine(this) } };

            // Comments are collected rather than skipped: a security block is where the reason for
            // a policy floor gets written down, and dropping them here loses them for good — the
            // printer can only re-emit what the AST carries.
            //
            // A comment on the same source line as the field before it is that field's inline
            // description; one on a later line is standalone prose that belongs on its own line.
            let pending: string[] = [];
            let seenField = false;
            let lastFieldLine = -1;

            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') {
                    if (getLine(child) === lastFieldLine && fields.policyDescription === undefined) {
                        fields.policyDescription = commentText(child);
                    } else {
                        pending.push(commentText(child));
                    }
                    continue;
                }
                const result = child.toAst(file, this.args.diag);
                if (result._type === 'policy') {
                    fields.policy = result.value;
                    lastFieldLine = result.line;
                } else {
                    lastFieldLine = -1;
                }
                if (pending.length > 0) {
                    fields.leadingComments = [...(fields.leadingComments ?? []), ...pending];
                    pending = [];
                }
                seenField = true;
            }

            // Anything left over sits after the last field. With no field at all it is still a
            // leading run, so an otherwise-empty block keeps its note.
            if (pending.length > 0) {
                if (seenField) fields.trailingComments = pending;
                else fields.leadingComments = [...(fields.leadingComments ?? []), ...pending];
            }

            return fields;
        },

        SecurityField(child) {
            return child.toAst(this.args.file, this.args.diag);
        },

        SecurityPolicyLine(_kw, _colon, valueNode) {
            const value = valueNode.toAst(this.args.file, this.args.diag) as string | false;
            // The inline description is attached by `SecurityBody_fields`, which can see whether a
            // following comment is on this line or the next one.
            return { _type: 'policy', value, line: getLine(this) };
        },

        PolicyValue_none(_noneKw) {
            return false;
        },

        PolicyValue_name(identNode) {
            return identNode.sourceString;
        },

        // Parsed only to reject it by name. Signature verification belongs to one operation and lives on
        // `op.signature`, while a security block cascades from options and routes and carries policy alone.
        SecuritySignatureLine(_signatureKw, _colon, valueNode) {
            const raw = valueNode.sourceString;
            this.args.diag.error(
                this.args.file,
                getLine(this),
                `'signature' is not allowed inside a security block, where it would have no effect and requests would not be verified. Declare it on the operation instead: signature: ${raw}`,
            );
            return { _type: 'signatureField' };
        },

        // ─── Plugins ─────────────────────────────────────────────────

        PluginsDecl(_pluginsKw, _colon, _lb, entries, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const result: Record<string, PluginValue> = {};
            for (let i = 0; i < entries.numChildren; i++) {
                const child = entries.child(i);
                if (child.ctorName === 'comment') continue;
                const entry = child.toAst(file, diag) as { key: string; value: PluginValue };
                result[entry.key] = entry.value;
            }
            return { _type: 'plugins', value: result };
        },

        PluginEntry(identNode, _colon, valueNode) {
            const key = identNode.sourceString;
            const value = valueNode.toAst(this.args.file, this.args.diag) as PluginValue;
            return { key, value };
        },

        PluginValue_string(stringNode) {
            return stringNode.toAst(this.args.file, this.args.diag);
        },

        PluginValue_number(numNode) {
            return numNode.toAst(this.args.file, this.args.diag);
        },

        PluginValue_boolean(boolNode) {
            return boolNode.toAst(this.args.file, this.args.diag);
        },

        PluginValue_null(_nullKw) {
            return null;
        },

        PluginValue_object(_lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const result: Record<string, PluginValue> = {};
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                const field = child.toAst(file, diag) as { key: string; value: PluginValue };
                result[field.key] = field.value;
            }
            return result;
        },

        PluginValue_array(_lb, items, _rb) {
            const file = this.args.file;
            const diag = this.args.diag;
            const result: PluginValue[] = [];
            for (let i = 0; i < items.numChildren; i++) {
                const child = items.child(i);
                if (child.ctorName === 'comment') continue;
                result.push(child.toAst(file, diag) as PluginValue);
            }
            return result;
        },

        PluginField(keyNode, _colon, valueNode) {
            const file = this.args.file;
            const diag = this.args.diag;
            const rawKey = keyNode.sourceString;
            const key = rawKey.startsWith('"') || rawKey.startsWith("'") ? rawKey.slice(1, -1) : rawKey;
            const value = valueNode.toAst(file, diag) as PluginValue;
            return { key, value };
        },

        // ─── Shared lexical rules ─────────────────────────────────────

        NonemptyListOf(first, _sep, rest) {
            const file = this.args.file;
            const diag = this.args.diag;
            const result = [first.toAst(file, diag)];
            for (let i = 0; i < rest.numChildren; i++) {
                result.push(rest.child(i).toAst(file, diag));
            }
            return result;
        },

        EmptyListOf() {
            return [];
        },

        stringLit(_q1, chars, _q2) {
            return chars.sourceString;
        },

        numberLit(_neg, _digits, _dot, _decimals) {
            return Number(this.sourceString);
        },

        booleanLit(_) {
            return this.sourceString === 'true';
        },

        identifier(_start, _rest) {
            return this.sourceString;
        },

        _terminal() {
            return this.sourceString;
        },

        _iter(...children) {
            return children.map(c => c.toAst(this.args.file, this.args.diag));
        },
    });

    return semantics;
}
