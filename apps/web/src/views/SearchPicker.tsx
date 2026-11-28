import { useEffect, useId, useRef, useState } from 'react';
import { type FilterOption, matchingOptions, nextOption } from './comboboxModel.ts';

export function SearchPicker({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: FilterOption[];
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const matches = matchingOptions(options, query ?? '', `All ${label.toLowerCase()}s`);
  const activeIndex = matches.findIndex((option) => option.value === active);
  const activeId = open && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined;
  const selected = options.find((option) => option.value === value);
  const choose = (option: FilterOption) => {
    input.current?.focus();
    setQuery(null);
    setActive(null);
    setOpen(false);
    onChange(option.value);
  };
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);
  return (
    <div className="search-picker" ref={root}>
      <label htmlFor={`${id}-input`}>{label}</label>
      <div className="combobox-field">
        <input
          ref={input}
          id={`${id}-input`}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${id}-options`}
          aria-activedescendant={activeId}
          autoComplete="off"
          placeholder={`Search ${label.toLowerCase()}s…`}
          onBlur={(event) => {
            if (!root.current?.contains(event.relatedTarget)) {
              setOpen(false);
              setQuery(null);
              setActive(null);
            }
          }}
          value={query ?? selected?.label ?? ''}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(null);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
              setActive(nextOption(matches, active, event.key === 'ArrowDown' ? 1 : -1));
            } else if (event.key === 'Enter' && open) {
              const choice = matches.find((option) => option.value === active) ?? (matches.length === 1 ? matches[0] : undefined);
              if (choice) {
                event.preventDefault();
                choose(choice);
              }
            } else if (event.key === 'Escape' && open) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              setQuery(null);
              setActive(null);
            } else if (event.key === 'Tab') {
              setOpen(false);
              setQuery(null);
              setActive(null);
            }
          }}
        />
        {(value || query) && (
          <button
            className="combobox-clear"
            type="button"
            aria-label={`Clear ${label.toLowerCase()} filter`}
            onClick={() => choose({ value: '', label: '', search: '' })}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
              <path d="M3 3l10 10M13 3L3 13" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
        )}
      </div>
      {/* The input owns keyboard focus; these options receive pointer selections. */}
      <div id={`${id}-options`} className="combobox-options" role="listbox" aria-label={`${label} choices`} hidden={!open}>
        {matches.map((option, index) => (
          <button
            key={option.value}
            id={`${id}-option-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={option.value === value}
            title={option.search || undefined}
            className={`combobox-option${option.value === active ? ' is-active' : ''}`}
            onClick={() => choose(option)}
          >
            {option.label}
          </button>
        ))}
        {!matches.length && (
          <button type="button" role="option" aria-selected={false} aria-disabled="true" disabled className="combobox-option">
            No matching {label.toLowerCase()}s
          </button>
        )}
      </div>
      <span className="sr-only" role="status">
        {open ? `${matches.length} matching options` : ''}
      </span>
    </div>
  );
}
