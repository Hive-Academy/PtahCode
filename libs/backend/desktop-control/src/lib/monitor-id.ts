const FNV1A_32_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_32_PRIME = 0x01000193;
const UTF8_ENCODER = new TextEncoder();

/**
 * Derives a stable host-issued monitor identifier (`m` + 8 lowercase hex
 * digits) from the 32-bit FNV-1a hash of the backend monitor id's UTF-8 bytes.
 */
export function deriveMonitorId(nativeId: string): string {
  const bytes = UTF8_ENCODER.encode(nativeId);
  let hash = FNV1A_32_OFFSET_BASIS;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, FNV1A_32_PRIME) >>> 0;
  }
  return `m${hash.toString(16).padStart(8, '0')}`;
}
