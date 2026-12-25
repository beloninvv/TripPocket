import type { PoolClient } from 'pg';
import type { NormalizedOperation, SyncEntity } from './entities.js';

// Keep exactly the six relationships enforced by the original business FKs.
// The record itself must be upserted before these edges are inserted.
export function parentKeys(op: NormalizedOperation): [SyncEntity, string][] {
  if (op.kind !== 'put') return [];
  const parents: [SyncEntity, string | null][] = [];
  switch (op.entity) {
    case 'transactions':
      parents.push(['categories', op.data.category_id], ['spheres', op.data.sphere_id],
        ['trips', op.data.trip_id]);
      break;
    case 'categories':
      parents.push(['spheres', op.data.sphere_id]);
      break;
    case 'templates':
      parents.push(['categories', op.data.category_id]);
      break;
    case 'fund_entries':
      parents.push(['funds', op.data.fund_id]);
      break;
  }
  return parents.filter((pair): pair is [SyncEntity, string] => pair[1] !== null);
}

export async function addEdges(client: PoolClient, owner: string, op: NormalizedOperation): Promise<void> {
  for (const [entity, id] of parentKeys(op)) {
    await client.query(
      'INSERT INTO sync_edges (owner_id, child_entity, child_key, parent_entity, parent_key) VALUES ($1,$2,$3,$4,$5)',
      [owner, op.entity, op.key, entity, id]
    );
  }
}
