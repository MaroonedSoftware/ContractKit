import { describe, it, expect } from 'vitest';
import { anchorRegex, regexHasAnchor } from '../src/regex-anchor.js';

describe('regexHasAnchor', () => {
    it('sees a leading ^ or an unescaped trailing $', () => {
        expect(regexHasAnchor('^foo')).toBe(true);
        expect(regexHasAnchor('foo$')).toBe(true);
        expect(regexHasAnchor('foo\\\\$')).toBe(true);
    });

    it('does not count an escaped trailing $ or a bare pattern', () => {
        expect(regexHasAnchor('price:\\$')).toBe(false);
        expect(regexHasAnchor('[a-z]+')).toBe(false);
    });
});

describe('anchorRegex', () => {
    it('wraps an unanchored pattern', () => {
        expect(anchorRegex('[a-z]+')).toBe('^[a-z]+$');
        expect(anchorRegex('price:\\$')).toBe('^price:\\$$');
    });

    it('leaves a pattern that anchors itself alone', () => {
        expect(anchorRegex('^foo')).toBe('^foo');
        expect(anchorRegex('foo$')).toBe('foo$');
        expect(anchorRegex('^[a-z]+$')).toBe('^[a-z]+$');
    });

    it('groups a top-level alternation so the anchors cover every branch', () => {
        expect(anchorRegex('cat|dog')).toBe('^(?:cat|dog)$');
        const re = new RegExp(anchorRegex('cat|dog'), 'u');
        for (const s of ['cat', 'dog']) expect(re.test(s)).toBe(true);
        for (const s of ['cats', 'hotdog', 'catdog']) expect(re.test(s)).toBe(false);
    });

    it('does not group a | that is escaped, in a class, or inside a group', () => {
        expect(anchorRegex('a\\|b')).toBe('^a\\|b$');
        expect(anchorRegex('[|]+')).toBe('^[|]+$');
        expect(anchorRegex('[\\]|]+')).toBe('^[\\]|]+$');
        expect(anchorRegex('(cat|dog)s')).toBe('^(cat|dog)s$');
    });

    it('full-matches the inputs from the report', () => {
        const re = new RegExp(anchorRegex('[a-z]+'), 'u');
        expect(re.test('abc')).toBe(true);
        for (const s of ['ABCa', 'ab cd']) expect(re.test(s)).toBe(false);
    });
});
