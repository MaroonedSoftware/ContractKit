import { describe, expect, it } from 'vitest';
import { generateRuntimeKt } from '../src/runtime.js';

describe('path segments', () => {
    const runtime = generateRuntimeKt('com.example.sdk');

    it('encodes a slash, which Ktor otherwise splits into segments', () => {
        expect(runtime).toContain('appendPathSegments(segments.toList(), encodeSlash = true)');
    });

    it('refuses dot segments', () => {
        expect(runtime).toContain('require(text != "." && text != "..")');
        expect(runtime).toContain("cannot be '$text'");
    });
});
