/**
 * IoPort — the ONLY seam to the outside world. Nodes are otherwise pure; only
 * the read node touches `io` (to read bytes and hash them) and the write node
 * (to emit text). Keeping this an interface means tests use an in-memory fake
 * and the engine stays deterministic and side-effect-auditable.
 */
export interface IoPort {
  /** Read raw bytes at a path. */
  readBytes(path: string): Uint8Array;
  /** Decode bytes to text (UTF-8 for the MVP; encoding detection is later). */
  decodeUtf8(bytes: Uint8Array): string;
  /** Write text to a path (used by the terminal write node). */
  writeText(path: string, text: string): void;
  /** Content hash of input bytes (SHA-256 hex) — proof of exactly what ran. */
  hash(bytes: Uint8Array): string;
}
