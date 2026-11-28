export interface FilterOption {
  value: string;
  label: string;
  search: string;
}

export function matchingOptions(options: readonly FilterOption[], query: string, allLabel: string): FilterOption[] {
  const text = query.trim().toLocaleLowerCase();
  return [{ value: '', label: allLabel, search: '' }, ...options].filter((option) =>
    `${option.label} ${option.search}`.toLocaleLowerCase().includes(text),
  );
}

export function nextOption(options: readonly FilterOption[], active: string | null, direction: 1 | -1): string | null {
  if (!options.length) return null;
  const index = options.findIndex((option) => option.value === active);
  const next = index < 0 ? (direction === 1 ? 0 : options.length - 1) : (index + direction + options.length) % options.length;
  return options[next]?.value ?? null;
}
