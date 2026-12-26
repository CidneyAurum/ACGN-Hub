const shared = Symbol("multiple owners");
type Claim = string | typeof shared;

function recordClaim(claims: Map<string, Claim>, path: string, owner: string): void {
  const previous = claims.get(path);
  claims.set(path, previous === undefined || previous === owner ? owner : shared);
}

/** An ancestor ends at a separator, so `vol1` and `vol10` are independent. */
function* parentPaths(path: string): Iterable<string> {
  for (let slash = path.lastIndexOf("/"); slash >= 0; slash = path.lastIndexOf("/", slash - 1)) {
    yield path.slice(0, slash);
    if (slash === 0) break;
  }
}

/** Index normalized paths. Only the distinction between one and several
 * owners matters because a lookup can exclude exactly one task. */
export class PathClaimIndex {
  private readonly exact = new Map<string, Claim>();
  private readonly descendants = new Map<string, Claim>();

  add(path: string, owner: string): void {
    recordClaim(this.exact, path, owner);
    for (const parent of parentPaths(path)) recordClaim(this.descendants, parent, owner);
  }

  hasExact(path: string, exceptId?: string): boolean {
    const owner = this.exact.get(path);
    return owner !== undefined && owner !== exceptId;
  }

  hasOverlap(path: string, exceptId?: string): boolean {
    const descendant = this.descendants.get(path);
    if ((descendant !== undefined && descendant !== exceptId) || this.hasExact(path, exceptId)) return true;
    for (const parent of parentPaths(path)) if (this.hasExact(parent, exceptId)) return true;
    return false;
  }
}
