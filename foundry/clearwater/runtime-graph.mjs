/**
 * Deterministic In-Memory Ontology Execution Graph for `TocOperations@3.7.0` Tabletop Sandbox.
 *
 * Executes the compiled `toc-ontology.package.json` and `implementation.mjs` bundle directly:
 * - Enforces `objectParameters` existence, `submissionCriteria` guard Functions, `expectedRevision`
 *   optimistic locking, `requestId` idempotency, R1 `addLink`/`removeLink` integrity, and
 *   Machinery `ProcessLog` emission (`TransferLegDispatchStateLog`, `AgencyCoordinationTicketStatusLog`, etc.).
 * - Never bypasses Ontology Actions or Function handlers.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function resolveExpr(expr, inputObj) {
  if (expr === null || expr === undefined) return expr;
  if (typeof expr !== 'object') return expr;
  if ('literal' in expr) return expr.literal;
  if ('parameter' in expr) {
    let cur = inputObj[expr.parameter];
    for (const seg of expr.path || []) {
      cur = cur == null ? undefined : cur[seg];
    }
    return cur;
  }
  return expr;
}

export class ClearwaterOntologyRuntime {
  constructor(pkg, reg) {
    this.pkg = pkg;
    this.doc = pkg.document;
    this.release = pkg.digest;
    this.handlers = reg.handlers;

    this.objectTypes = new Map(this.doc.objectTypes.map((o) => [o.apiName, o]));
    this.linkTypes = new Map(this.doc.linkTypes.map((l) => [l.apiName, l]));
    this.actionTypes = new Map(this.doc.actionTypes.map((a) => [a.apiName, a]));
    this.functionTypes = new Map(this.doc.functionTypes.map((f) => [f.apiName, f]));

    // Map targetObjectType -> [{ logType, property, linkApiName }]
    this.machineryByTarget = new Map();
    for (const obj of this.doc.objectTypes) {
      if (!obj.machinery) continue;
      const logCls = obj.typeClasses?.find((c) => c.kind === 'machinery-log')?.name;
      const propCls = obj.typeClasses?.find((c) => c.kind === 'machinery-property')?.name;
      const procLink = this.doc.linkTypes.find(
        (l) => l.from.type === obj.apiName && l.from.name === 'process' && l.to.type === logCls,
      );
      if (logCls && propCls && procLink) {
        const list = this.machineryByTarget.get(logCls) || [];
        list.push({ logType: obj.apiName, property: propCls, linkApiName: procLink.apiName, def: obj.machinery });
        this.machineryByTarget.set(logCls, list);
      }
    }

    this.resetStore();
  }

  static async fromInstallationDir(installDir) {
    const manifest = JSON.parse(await readFile(resolve(installDir, 'manifest.json'), 'utf8'));
    const pkg = JSON.parse(await readFile(resolve(installDir, manifest.definition), 'utf8'));
    const mod = await import(pathToFileURL(resolve(installDir, manifest.implementation.file)).href);
    const reg = await mod.register({});
    return new ClearwaterOntologyRuntime(pkg, reg);
  }

  resetStore() {
    this.objectsByKey = new Map(); // `${type}:${id}` -> { ref: { type, id }, revision, properties }
    this.edges = new Set(); // JSON `${linkApiName}|${fromType}:${fromId}|${toType}:${toId}`
    this.idempotency = new Map(); // requestId -> result
    this.processSequence = 0;
    this.auditCounters = {
      actionsCommitted: 0,
      guardRejections: 0,
      revisionConflicts: 0,
    };
  }

  _key(ref) {
    return `${ref.type}:${ref.id}`;
  }

  _edgeKey(link, from, to) {
    return `${link}|${from.type}:${from.id}|${to.type}:${to.id}`;
  }

  createObjectsReader(scenarioName = null) {
    const self = this;
    return {
      model: scenarioName ? { scenario: scenarioName } : {},
      async read(ref) {
        assert(ref && ref.type && ref.id, 'Invalid ObjectRef');
        const row = self.objectsByKey.get(self._key(ref));
        if (!row) throw new Error(`Object not found: ${ref.type}:${ref.id}`);
        return structuredClone(row);
      },
      async query({ type, from, where = {}, select, orderBy, limit = 100 }) {
        let candidates = [];
        if (from?.object && from?.link) {
          const srcType = from.object.type;
          const navName = from.link;
          // Find matching LinkType navigation from srcType
          const linkDef = self.doc.linkTypes.find(
            (l) =>
              (l.from.type === srcType && l.from.name === navName && l.to.type === type) ||
              (l.to.type === srcType && l.to.name === navName && l.from.type === type),
          );
          if (!linkDef) throw new Error(`Unknown link navigation ${srcType}.${navName} -> ${type}`);
          const forward = linkDef.from.type === srcType && linkDef.from.name === navName;
          const prefix = `${linkDef.apiName}|`;
          const targetIds = new Set();
          for (const e of self.edges) {
            if (!e.startsWith(prefix)) continue;
            const [, fKey, tKey] = e.split('|');
            const srcKey = `${from.object.type}:${from.object.id}`;
            if (forward && fKey === srcKey) targetIds.add(tKey);
            if (!forward && tKey === srcKey) targetIds.add(fKey);
          }
          for (const tKey of targetIds) {
            const row = self.objectsByKey.get(tKey);
            if (row && row.ref.type === type) candidates.push(row);
          }
        } else {
          for (const row of self.objectsByKey.values()) {
            if (row.ref.type === type) candidates.push(row);
          }
        }

        candidates = candidates.filter((row) =>
          Object.entries(where).every(([k, v]) => row.properties[k] === v),
        );

        if (Array.isArray(orderBy) && orderBy.length > 0) {
          const { property, direction = 'asc' } = orderBy[0];
          const dirMul = direction === 'desc' ? -1 : 1;
          candidates.sort((a, b) => {
            const av = a.properties[property] ?? '';
            const bv = b.properties[property] ?? '';
            return av < bv ? -1 * dirMul : av > bv ? 1 * dirMul : 0;
          });
        }

        const sliced = candidates.slice(0, limit).map((row) => {
          const cloned = structuredClone(row);
          if (Array.isArray(select) && select.length > 0) {
            cloned.properties = Object.fromEntries(
              select.filter((k) => k in cloned.properties).map((k) => [k, cloned.properties[k]]),
            );
          }
          return cloned;
        });

        return {
          items: sliced,
          cursor: candidates.length > limit ? 'has_more' : null,
        };
      },
    };
  }

  async callFunction(apiName, input = {}, scenarioName = null) {
    const fn = this.handlers.get(apiName);
    if (!fn) throw new Error(`Unknown Ontology Function: ${apiName}`);
    return fn(input, { objects: this.createObjectsReader(scenarioName) });
  }

  async applyAction(apiName, input = {}, requestId = null, actor = 'toc-dispatcher') {
    if (requestId && this.idempotency.has(requestId)) {
      return structuredClone(this.idempotency.get(requestId));
    }

    const act = this.actionTypes.get(apiName);
    if (!act) throw new Error(`Unknown Ontology Action: ${apiName}`);

    const reader = this.createObjectsReader(null);

    // 1. Validate objectParameters exist
    for (const [paramName, expectedType] of Object.entries(act.objectParameters || {})) {
      const ref = input[paramName];
      if (!ref || typeof ref !== 'object') {
        throw new Error(`Missing objectParameter ${paramName} on ${apiName}`);
      }
      const row = this.objectsByKey.get(this._key(ref));
      if (!row) throw new Error(`Referenced object ${ref.type}:${ref.id} does not exist`);
      const objDef = this.objectTypes.get(row.ref.type);
      if (row.ref.type !== expectedType && !objDef?.interfaces?.[expectedType]) {
        throw new Error(`Type mismatch for ${paramName}: expected ${expectedType}, got ${row.ref.type}`);
      }
    }

    // 2. Evaluate submissionCriteria guards
    for (const crit of act.submissionCriteria || []) {
      if (crit.executionContext && crit.executionContext !== 'live') continue;
      const args = Object.fromEntries(
        Object.entries(crit.arguments || {}).map(([k, expr]) => [k, resolveExpr(expr, input)]),
      );
      const passed = await this.handlers.get(crit.function)(args, { objects: reader });
      if (!passed) {
        this.auditCounters.guardRejections += 1;
        throw new Error(`Guard rejected [${apiName}/${crit.function}]: ${crit.message}`);
      }
    }

    // 3. Stage & validate rules atomically before committing
    const stagedObjects = new Map();
    const stagedAddEdges = [];
    const stagedRemoveEdges = [];
    const processTransitions = [];
    const nowIso = new Date().toISOString();

    const getCurrent = (ref) => stagedObjects.get(this._key(ref)) || this.objectsByKey.get(this._key(ref));

    for (const rule of act.rules || []) {
      if (rule.op === 'createObject') {
        const type = rule.object.type;
        const id = resolveExpr(rule.object.id, input);
        const ref = { type, id };
        const key = this._key(ref);
        if (getCurrent(ref)) throw new Error(`Object already exists: ${key}`);
        const props = {};
        for (const [k, expr] of Object.entries(rule.properties)) {
          const val = resolveExpr(expr, input);
          if (val !== undefined) props[k] = val;
        }
        stagedObjects.set(key, { ref, revision: 1, properties: props });

        for (const mach of this.machineryByTarget.get(type) || []) {
          const newState = props[mach.property];
          if (newState !== undefined) {
            processTransitions.push({ mach, ref, oldState: null, newState });
          }
        }
      } else if (rule.op === 'editObject') {
        const targetRef = resolveExpr(rule.object, input);
        const expectedRev = resolveExpr(rule.expectedRevision, input);
        const existing = getCurrent(targetRef);
        if (!existing) throw new Error(`Cannot edit missing object ${this._key(targetRef)}`);
        if (expectedRev !== undefined && existing.revision !== expectedRev) {
          this.auditCounters.revisionConflicts += 1;
          throw new Error(
            `Revision conflict on ${this._key(targetRef)}: expected v${expectedRev}, actual v${existing.revision}`,
          );
        }
        const updatedProps = structuredClone(existing.properties);
        for (const [k, expr] of Object.entries(rule.properties)) {
          const val = resolveExpr(expr, input);
          if (val !== undefined) updatedProps[k] = val;
        }
        stagedObjects.set(this._key(targetRef), {
          ref: structuredClone(existing.ref),
          revision: existing.revision + 1,
          properties: updatedProps,
        });

        for (const mach of this.machineryByTarget.get(existing.ref.type) || []) {
          const oldState = existing.properties[mach.property] ?? null;
          const newState = updatedProps[mach.property] ?? null;
          if (oldState !== newState) {
            processTransitions.push({ mach, ref: existing.ref, oldState, newState });
          }
        }
      } else if (rule.op === 'deleteObject') {
        const targetRef = resolveExpr(rule.object, input);
        const expectedRev = resolveExpr(rule.expectedRevision, input);
        const existing = getCurrent(targetRef);
        if (!existing) throw new Error(`Cannot delete missing object ${this._key(targetRef)}`);
        if (expectedRev !== undefined && existing.revision !== expectedRev) {
          this.auditCounters.revisionConflicts += 1;
          throw new Error(`Revision conflict on delete ${this._key(targetRef)}`);
        }
        stagedObjects.set(this._key(targetRef), null);
      } else if (rule.op === 'addLink') {
        const from = { type: rule.from.type, id: resolveExpr(rule.from.id, input) };
        const to = { type: rule.to.type, id: resolveExpr(rule.to.id, input) };
        stagedAddEdges.push({ link: rule.link, from, to });
      } else if (rule.op === 'removeLink') {
        const from = { type: rule.from.type, id: resolveExpr(rule.from.id, input) };
        const to = { type: rule.to.type, id: resolveExpr(rule.to.id, input) };
        stagedRemoveEdges.push({ link: rule.link, from, to });
      }
    }

    // 4. Commit staged mutations + Machinery ProcessLog entries
    for (const [k, row] of stagedObjects.entries()) {
      if (row === null) this.objectsByKey.delete(k);
      else this.objectsByKey.set(k, row);
    }
    for (const e of stagedRemoveEdges) {
      this.edges.delete(this._edgeKey(e.link, e.from, e.to));
    }
    for (const e of stagedAddEdges) {
      this.edges.add(this._edgeKey(e.link, e.from, e.to));
    }

    for (const tr of processTransitions) {
      this.processSequence += 1;
      const logId = `${tr.mach.logType}:${tr.ref.id}:${this.processSequence}`;
      const logRef = { type: tr.mach.logType, id: logId };
      this.objectsByKey.set(this._key(logRef), {
        ref: logRef,
        revision: 1,
        properties: {
          id: logId,
          name: `${tr.ref.id} ${tr.oldState ?? 'init'} -> ${tr.newState}`,
          processId: tr.ref.id,
          property: tr.mach.property,
          oldState: tr.oldState,
          newState: tr.newState,
          timestamp: nowIso,
          recordedAt: nowIso,
          sequence: String(this.processSequence),
          action: apiName,
          requestId: requestId || null,
          taskId: null,
          source: 'clearwater_sandbox',
          actor,
          release: this.release,
        },
      });
      this.edges.add(this._edgeKey(tr.mach.linkApiName, logRef, tr.ref));
    }

    this.auditCounters.actionsCommitted += 1;
    const resultRef = act.result
      ? { type: act.result.type, id: resolveExpr(act.result.id, input) }
      : null;
    const out = {
      ok: true,
      action: apiName,
      requestId,
      result: resultRef,
      revision: resultRef ? this.objectsByKey.get(this._key(resultRef))?.revision ?? 1 : 1,
    };
    if (requestId) this.idempotency.set(requestId, out);
    return structuredClone(out);
  }
}
