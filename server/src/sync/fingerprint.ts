import { createHash } from 'node:crypto';
import { canonicalJson, type NormalizedOperation } from './entities.js';

/**
 * The fingerprint covers the semantic operation, not transport metadata:
 * entity, key, kind, base version and the normalized put payload. Reordering
 * JSON object keys therefore does not change it, while a changed amount,
 * version, key or delete/put kind does.
 */
export function operationFingerprint(operation: NormalizedOperation): string {
  const payload = {
    entity: operation.entity,
    key: operation.key,
    kind: operation.kind,
    baseVersion: operation.baseVersion.toString(),
    data: operation.data,
  };
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}
