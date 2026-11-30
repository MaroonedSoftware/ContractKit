/**
 * Whether a `regex=` source already anchors itself: a leading `^`, or a trailing `$` that is not
 * escaped. A pattern with either is the author's own choice and is published as written.
 */
export function regexHasAnchor(source: string): boolean {
    if (source.startsWith('^')) return true;
    if (!source.endsWith('$')) return false;
    // The trailing `$` is an anchor only if it isn't escaped: an even run of backslashes before it
    // (zero included) leaves it unescaped.
    let i = source.length - 2;
    let backslashes = 0;
    while (i >= 0 && source[i] === '\\') {
        backslashes++;
        i--;
    }
    return backslashes % 2 === 0;
}

/**
 * Whether `source` has a `|` outside every group and character class. Such a pattern binds looser
 * than the anchors around it: `^cat|dog$` means `^cat` or `dog$`, so it needs a group to anchor.
 */
function hasTopLevelAlternation(source: string): boolean {
    let depth = 0;
    let inClass = false;
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (inClass) {
            if (c === ']') inClass = false;
        } else if (c === '[') {
            inClass = true;
        } else if (c === '(') {
            depth++;
        } else if (c === ')') {
            if (depth > 0) depth--;
        } else if (c === '|' && depth === 0) {
            return true;
        }
    }
    return false;
}

/**
 * The pattern a `regex=/source/` constraint means: the whole value must match. Every generator that
 * enforces or publishes the constraint calls this, so the Zod schema and the OpenAPI `pattern` (an
 * unanchored ECMA-262 search in JSON Schema) accept the same strings.
 *
 * A source that anchors itself is returned unchanged. Otherwise it is wrapped as `^source$`, with a
 * non-capturing group when the source has a top-level alternation, since `^cat|dog$` would match
 * `"cats"` and `"hotdog"`.
 */
export function anchorRegex(source: string): string {
    if (regexHasAnchor(source)) return source;
    return hasTopLevelAlternation(source) ? `^(?:${source})$` : `^${source}$`;
}
