interface Table { scopes: number[] }

export function wire(table: Table): void {
  for (const scope of table.scopes) {
    copyInherited(table, scope);
  }
}

function copyInherited(table: Table, scope: number): void {
  table.scopes.push(scope + 1);
}

export function follow(start: number): number[] {
  const reached = [start];

  for (const each of reached) {
    reached.push(each + 1);
  }
  return reached;
}
