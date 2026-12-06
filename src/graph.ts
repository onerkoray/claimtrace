import type { Location, Report, Selector } from "./schema.js";

export class ImpactGraph {
  private readonly groups = new Map<string, Report["impact"][number]>();

  add(identity: string, format: string, selector: Selector, id: string, location: Location) {
    const key = selector.kind === "pointer" ? [selector.pointer] : [selector.key, selector.equals, selector.column];
    const member = { id, location };
    return {
      source: this.addMember("source", [identity], member),
      field: this.addMember("field", [identity, format, ...key], member),
    };
  }

  private addMember(scope: "source" | "field", keys: string[], member: { id: string; location: Location }) {
    const key = JSON.stringify([scope, keys]);
    let group = this.groups.get(key);
    if (!group) {
      group = { id: `impact-${this.groups.size + 1}`, scope, claims: [] };
      this.groups.set(key, group);
    }
    group.claims.push(member);
    return group.id;
  }

  all() {
    return [...this.groups.values()];
  }
}
