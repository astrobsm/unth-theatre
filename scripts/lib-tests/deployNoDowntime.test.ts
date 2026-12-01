import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

/**
 * A deploy must not take the theatre server down.
 *
 * `next build` wrote straight into .next — the directory the LIVE server
 * reads. Next serves chunks lazily, by path, at request time, so for the whole
 * of a multi-minute build the running app was reading a tree being rewritten
 * underneath it. That is where this box's 502s came from.
 *
 * Stopping the app first does not fix it: it trades a few minutes of 502s for
 * a few minutes of nothing, and it removes the protection the deploy script is
 * built around — that a FAILED build leaves the previous one serving. On
 * 1 December the build refused for an unrelated reason and the server stayed
 * down, because it had been stopped first.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const DEPLOY = 'scripts/local-server/deploy.sh';

describe('the build happens beside the running app, never underneath it', () => {
  const sh = () => read(DEPLOY);

  it('builds into a staging directory', () => {
    expect(sh()).toContain('NEXT_DIST_DIR=$STAGE_DIR npm run build:server');
    expect(sh()).toContain('STAGE_DIR=".next-build"');
  });

  it('never builds straight into the live tree', () => {
    // The whole fault, in one line. A bare `npm run build:server` with no
    // NEXT_DIST_DIR writes into .next while the server is reading it.
    const body = sh().replace(/^\s*#.*$/gm, '');
    expect(body).not.toMatch(/as_app\s+"npm run build:server"/);
  });

  it('the config honours the variable, and defaults to .next', () => {
    // Start must be unaffected: nothing sets this at run time.
    const cfg = read('next.config.js');
    expect(cfg).toContain("distDir: process.env.NEXT_DIST_DIR || '.next'");
  });
});

describe('a half-finished build never reaches the live tree', () => {
  const sh = () => read(DEPLOY);

  it('checks BUILD_ID before swapping anything', () => {
    // A build that ended early leaves a directory that looks plausible and
    // serves 502s. BUILD_ID is written last.
    expect(sh()).toContain('test -f $STAGE_DIR/BUILD_ID');
    const checkAt = sh().indexOf('BUILD_ID');
    const swapAt = sh().indexOf('mv $STAGE_DIR .next');
    expect(checkAt).toBeGreaterThan(-1);
    expect(swapAt).toBeGreaterThan(checkAt);
  });

  it('says the previous build is still serving when it refuses', () => {
    // The sentence matters: whoever reads it at 7am needs to know the theatre
    // is still up before they start firefighting.
    expect(sh()).toContain('the previous build is still serving');
  });

  it('swaps by renaming rather than rewriting in place', () => {
    expect(sh()).toContain('mv $STAGE_DIR .next');
  });

  it('keeps the previous tree rather than deleting it', () => {
    // So a bad deploy can be put back by hand.
    expect(sh()).toContain('.next-prev');
  });
});

describe('the app is not stopped before the build', () => {
  it('the deploy script never stops pm2 on its way in', () => {
    // It restarts at step 5, once there is something new to serve. Stopping
    // first is what turned a correct refusal into an outage.
    const body = read(DEPLOY).replace(/^\s*#.*$/gm, '');
    expect(body).not.toMatch(/pm2\s+stop\s+orm/);
    expect(body).toContain('pm2 restart orm');
  });
});

describe('a deploy does not dirty the tree it will pull into next time', () => {
  it('tsconfig declares the staging types path, so next build has nothing to add', () => {
    // next build REWRITES tsconfig.json to add ${distDir}/types. With the
    // deploy building into .next-build, every deploy left tsconfig modified
    // on the server — and deploy.sh correctly refuses to pull over changes
    // that exist only on that box, so the deploy AFTER each deploy failed.
    // Declared up front, Next finds nothing to change.
    const ts = read('tsconfig.json');
    expect(ts).toContain('.next-build/types/**/*.ts');
    expect(ts).toContain('.next/types/**/*.ts');
  });

  it('the staging and previous trees are not committed', () => {
    // Build output. They turned up as untracked clutter on the server the
    // first time the rotation ran.
    const ignore = read('.gitignore');
    expect(ignore).toContain('/.next-build/');
    expect(ignore).toContain('/.next-prev/');
  });
});
