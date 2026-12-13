// Run after scripts/check_route_review.py in a dedicated synthetic schema.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {world,db} from './runtime.mjs';
import {task,hash} from './fixture.mjs';

try {
  const {apply,graph}=await world();
  const before=await graph.read(task);
  const {items}=await graph.query({type:'RouteImpact',where:{transferId:task.id},limit:50});
  const old=items.find(r=>r.properties.reviewState==='pending' && r.properties.taskRevision<before.revision);
  assert(old,'Run the two-desk handoff test first');
  const now=Date.now();
  const stale={impact:old.ref,transfer:task,taskRevision:old.properties.taskRevision,
    expectedRevision:old.revision,reviewedAt:new Date(now).toISOString()};
  for(const revision of [stale.taskRevision,before.revision]) {
    await assert.rejects(apply('ApproveShuttleRoute',{...stale,taskRevision:revision},randomUUID()),/Stale or mismatched route/);
  }
  const {geometry,routeDigest,meters,seconds}=old.properties;
  const expired={geometry,routeDigest,meters,seconds,provider:'OSRM',transfer:task,taskRevision:before.revision,
    id:hash(randomUUID()),plannedAt:new Date(now-301000).toISOString(),validUntil:new Date(now-1000).toISOString()};
  await assert.rejects(apply('ProposeShuttleRoute',expired,randomUUID()),/Stale or mismatched route/);
  await assert.rejects(apply('ProposeShuttleRoute',{...expired,routeDigest:hash('tampered'),
    plannedAt:new Date(now).toISOString(),validUntil:new Date(now+300000).toISOString()},randomUUID()),/Stale or mismatched route/);
  assert.equal((await graph.read(task)).revision,before.revision);
  assert.equal((await graph.read(old.ref)).revision,old.revision);
  console.log('Foundry rejected stale and rebound approvals, expired input and digest mismatch');
} finally {await db.close();}
