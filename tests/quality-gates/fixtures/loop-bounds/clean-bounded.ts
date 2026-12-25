export function bounded(items: number[]): number {
  let sum = 0;
  for (const item of items) {
    sum += item;
  }
  for (let index = 0; index < items.length; index += 1) {
    sum += items[index] ?? 0;
  }
  return sum;
}

interface Table { scopes: number[] }

export function collected(table: Table): number[] {
  const found: number[] = [];
  for (const scope of table.scopes) {
    found.push(scope);
  }
  for (const each of found) {
    report(each);
  }
  // Bounded: a copy of the list, which does not grow with it.
  for (const scope of [...table.scopes]) {
    report(scope);
  }
  return found;
}

function report(each: number): void {}
