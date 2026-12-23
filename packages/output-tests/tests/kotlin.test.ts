import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildOnce } from './harness.js';

/**
 * Whether the generated Kotlin SDK actually compiles.
 *
 * Snapshots catch a change in what is emitted; they cannot tell a valid file from one the compiler
 * rejects. This builds the scaffold's own Gradle project, so it also checks that the versions the
 * scaffold pins resolve and work together. Only the JVM target is built: it is the one the scaffold
 * turns on, and it compiles the same `commonMain` sources as the others.
 *
 * CI installs Gradle, so this runs there. The gate is for a contributor's machine that has none.
 */

const hasGradle = spawnSync('gradle', ['--version'], { encoding: 'utf-8' }).status === 0;

/** Gradle could not download the compiler or a library. Says nothing about the generated code. */
const OFFLINE = /Could not resolve |could not resolve plugin artifact/;

const { files } = await buildOnce();

/** Write the emitted Kotlin tree to a temp directory and build it. Returns the compiler's diagnostics. */
async function build(): Promise<{ status: number | null; diagnostics: string[]; output: string }> {
    const root = mkdtempSync(join(tmpdir(), 'ck-kotlin-'));
    let projectDir: string | undefined;

    for (const [path, content] of files.kotlin) {
        // Paths are rootDir-relative POSIX, e.g. `ktsdk/src/commonMain/kotlin/com/example/sdk/KitchenSink.kt`.
        const abs = resolve(root, path);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, 'utf-8');
        if (path.endsWith('/build.gradle.kts')) projectDir = dirname(abs);
    }

    if (!projectDir) throw new Error('The Kotlin plugin emitted no build.gradle.kts; scaffold must be on for this suite.');

    // In-process and without a daemon, so nothing outlives the test.
    const args = ['compileKotlinJvm', '--no-daemon', '--console=plain', '-Pkotlin.compiler.execution.strategy=in-process'];

    // Not `spawnSync`: a cold build can take over a minute, and vitest gives up on a worker that is
    // blocked for that long.
    const { status, output } = await new Promise<{ status: number | null; output: string }>((done, fail) => {
        const child = spawn('gradle', args, { cwd: projectDir, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        child.stdout.setEncoding('utf-8').on('data', (text: string) => (output += text));
        child.stderr.setEncoding('utf-8').on('data', (text: string) => (output += text));
        child.on('error', fail);
        child.on('close', status => done({ status, output }));
    });

    const diagnostics = output
        .split('\n')
        .filter(line => /^[ew]: /.test(line))
        .map(line => line.trim())
        .sort();

    return { status, diagnostics, output };
}

/** A cold build downloads the Kotlin compiler and Ktor before it compiles anything. */
const BUILD_TIMEOUT_MS = 300_000;

describe.skipIf(!hasGradle)('generated Kotlin', () => {
    it(
        'compiles with no errors and no warnings',
        async ctx => {
            const { status, diagnostics, output } = await build();
            // Never in CI, where standing down would hide that nothing was compiled.
            if (status !== 0 && !process.env.CI && OFFLINE.test(output)) {
                ctx.skip(`no Maven repository reachable, so the build cannot resolve its dependencies:\n${output}`);
            }

            expect(diagnostics).toEqual([]);
            expect(status, output).toBe(0);
        },
        BUILD_TIMEOUT_MS,
    );
});
