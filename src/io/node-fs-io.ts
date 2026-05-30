/** Real IoPort backed by Node's fs + crypto. The one impure module. */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { IoPort } from "./io-port.js";

export class NodeFsIo implements IoPort {
  readBytes(path: string): Uint8Array {
    return new Uint8Array(readFileSync(path));
  }

  decodeUtf8(bytes: Uint8Array): string {
    return new TextDecoder("utf-8").decode(bytes);
  }

  writeText(path: string, text: string): void {
    writeFileSync(path, text, { encoding: "utf-8" });
  }

  hash(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
  }
}

/**
 * In-memory IoPort for tests/demos: a virtual filesystem. Deterministic and
 * side-effect-free against the real disk.
 */
export class MemoryIo implements IoPort {
  private files = new Map<string, Uint8Array>();

  constructor(seed?: Record<string, string>) {
    if (seed) {
      for (const [path, text] of Object.entries(seed)) {
        this.files.set(path, new TextEncoder().encode(text));
      }
    }
  }

  putText(path: string, text: string): void {
    this.files.set(path, new TextEncoder().encode(text));
  }

  getText(path: string): string | undefined {
    const b = this.files.get(path);
    return b ? new TextDecoder("utf-8").decode(b) : undefined;
  }

  readBytes(path: string): Uint8Array {
    const b = this.files.get(path);
    if (!b) throw new Error(`MemoryIo: no such file: ${path}`);
    return b;
  }

  decodeUtf8(bytes: Uint8Array): string {
    return new TextDecoder("utf-8").decode(bytes);
  }

  writeText(path: string, text: string): void {
    this.putText(path, text);
  }

  hash(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
  }
}
