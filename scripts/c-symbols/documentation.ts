/** What AutoDoc extracted from the C sources, as a flat list of documented symbols. */

import { renderBlocks, renderSignature, parseXml, type XmlNode } from "../../server/src/features/xmlParser";

export interface DocumentedSymbol {
  /** As documented: `Stdio.Fd.read`, `sizeof`. */
  path: string;
  kind: "module" | "class" | "function" | "constant" | "variable";
  file: string;
  /** Null for a class or module: AutoDoc has no position for those. */
  line: number | null;
  signatures: string[];
  markdown: string;
}

const KINDS: Record<string, DocumentedSymbol["kind"]> = {
  method: "function", constant: "constant", variable: "variable", class: "class", module: "module", enum: "class",
};

export function documentedSymbols(file: string, xml: string): DocumentedSymbol[] {
  const found: DocumentedSymbol[] = [];
  collect(parseXml(xml), "", file, found);
  return found;
}

function elements(node: XmlNode): XmlNode[] {
  return (node.children ?? []).filter(child => child.type === "element");
}

function documentation(node: XmlNode): string {
  const doc = elements(node).find(child => child.tag === "doc");
  return doc ? renderBlocks([doc]).join("\n").trim() : "";
}

function collect(node: XmlNode, prefix: string, file: string, found: DocumentedSymbol[]): void {
  for (const child of elements(node)) {
    const name = child.attrs?.["name"] ?? "";
    if (child.tag === "autodoc") collect(child, prefix, file, found);
    // `cpp::` and `lfun::` document directives and callbacks: no name leads to them.
    else if (child.tag === "namespace") {
      if (name === "predef") collect(child, "", file, found);
    } else if (child.tag === "docgroup") collectGroup(child, prefix, file, found);
    else if (KINDS[child.tag ?? ""] && name) {
      const path = prefix + name;
      const kind = KINDS[child.tag ?? ""];
      found.push({ path, kind, file, line: null, signatures: [`${kind} ${name}`], markdown: documentation(child) });
      collect(child, `${path}.`, file, found);
    }
  }
}

/** A group documents one name with several signatures, or several names together. */
function collectGroup(group: XmlNode, prefix: string, file: string, found: DocumentedSymbol[]): void {
  const markdown = documentation(group);
  // Bounded by the members of one group.
  const byName = new Map<string, DocumentedSymbol>();
  for (const member of elements(group)) {
    const name = member.attrs?.["name"];
    const kind = KINDS[member.tag ?? ""];
    if (!name || !kind) continue;
    const position = elements(member).find(child => child.tag === "source-position");
    const signature = renderSignature(member);
    const known = byName.get(name);
    if (known) known.signatures.push(signature);
    else {
      byName.set(name, {
        path: prefix + name, kind, file, line: Number(position?.attrs?.["first-line"]) || null, signatures: [signature], markdown,
      });
    }
  }
  found.push(...byName.values());
}
