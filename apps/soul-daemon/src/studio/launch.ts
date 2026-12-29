/**
 * A private, short-lived browser handoff. Neither the file name nor the URL
 * carries a credential. There is no HTTP operation to create a launch file.
 */

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';

import { StudioSession } from '../api/studio-session.js';
import { STUDIO_DEV_ORIGIN } from '../api/wire.js';

const LIFETIME_MS = 60_000;
const BODY_BYTES = 'code='.length + 43;

function launchPage(code: string): string {
  const nonce = randomBytes(16).toString('base64');
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action ${STUDIO_DEV_ORIGIN}; script-src 'nonce-${nonce}'">
<title>正在打开 Soul Studio</title>
<form method="post" action="${STUDIO_DEV_ORIGIN}/local/connect" autocomplete="off">
<input type="hidden" name="code" value="${code}">
<button type="submit">打开 Soul Studio</button>
</form>
<script nonce="${nonce}">document.forms[0].submit()</script></html>`;
}

export class StudioLaunch {
  readonly session = new StudioSession();
  readonly #dataDir: string;
  #pending: {
    readonly file: string;
    readonly body: Buffer;
    readonly deadline: number;
    readonly expiry: NodeJS.Timeout;
  } | null = null;

  constructor(dataDir: string) {
    this.#dataDir = dataDir;
  }

  prepare(): string {
    this.#discard();
    const code = randomBytes(32).toString('base64url');
    const file = join(this.#dataDir, `.studio-open-${randomUUID()}.html`);
    writeFileSync(file, launchPage(code), { flag: 'wx', mode: 0o600 });
    this.#pending = {
      file,
      body: Buffer.from(`code=${code}`),
      deadline: Date.now() + LIFETIME_MS,
      expiry: setTimeout(() => this.#discard(), LIFETIME_MS).unref(),
    };
    return file;
  }

  async redeem(request: IncomingMessage): Promise<string | null> {
    const { headers } = request;
    // Opaque origins are not proof of identity. Only possession of the
    // complete, unused random form body authorizes this navigation.
    if (
      this.#pending === null ||
      headers.origin !== 'null' ||
      headers['sec-fetch-mode'] !== 'navigate' ||
      headers['sec-fetch-dest'] !== 'document' ||
      headers['content-type'] !== 'application/x-www-form-urlencoded' ||
      headers['content-length'] !== String(BODY_BYTES)
    )
      return null;

    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    // A second request or a timer may have won while the body was arriving.
    // No await between the final comparison, consumption and issuance.
    const pending = this.#pending;
    if (
      pending === null ||
      Date.now() >= pending.deadline ||
      body.length !== BODY_BYTES ||
      !timingSafeEqual(pending.body, body)
    )
      return null;
    this.#discard();
    return this.session.issue();
  }

  disconnect(request: IncomingMessage): boolean {
    const { origin, authorization } = request.headers;
    if (
      origin !== STUDIO_DEV_ORIGIN ||
      !authorization?.startsWith('Bearer ') ||
      this.session.authorize(authorization.slice('Bearer '.length)) === null
    )
      return false;
    this.session.revoke();
    return true;
  }

  close(): void {
    this.#discard();
    this.session.revoke();
  }

  #discard(): void {
    const pending = this.#pending;
    if (pending === null) return;
    this.#pending = null;
    clearTimeout(pending.expiry);
    pending.body.fill(0);
    try {
      unlinkSync(pending.file);
    } catch {
      // Even a locked or already deleted file can never be redeemed again.
    }
  }
}
