import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

// Include the Python command-boundary proof in the repository's normal CI suite.
it('enforces minimal effective token permissions for every CI job', () => {
  let python = 'python3';
  if (process.platform === 'win32') {
    const found = spawnSync('uv', ['python', 'find'], { encoding: 'utf8' });
    expect(found.status, found.stderr).toBe(0);
    python = found.stdout.trim();
  }
  const result = spawnSync(
    python,
    ['-m', 'unittest', 'scripts.tests.test_check_ci_runner_isolation'],
    { encoding: 'utf8', timeout: 30_000 },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
