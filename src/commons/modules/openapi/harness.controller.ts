import { readFileSync } from 'node:fs';
import { Controller, Get, Header } from '@nestjs/common';
import { ROUTER } from '@configs/route.config.js';

const CANDIDATES = ['harness/index.html', '../harness/index.html'];

function loadHarness(): string {
  for (const path of CANDIDATES) {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      continue;
    }
  }
  return '<!doctype html><title>Harness missing</title><p>harness/index.html was not shipped with this build.';
}

/**
 * Served by the API rather than opened from disk, so the demo is same-origin:
 * no CORS to enable, nothing to configure, and the page can be shown over a
 * share without a second server running.
 */
@Controller()
export class HarnessController {
  private readonly page = loadHarness();

  @Get(ROUTER.HARNESS)
  @Header('content-type', 'text/html; charset=utf-8')
  index(): string {
    return this.page;
  }
}
