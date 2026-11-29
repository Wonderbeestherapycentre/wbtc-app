"use client";

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";

/**
 * Drop-in replacement for a native <select> that adds a search box.
 *
 *   <Select value={x} onChange={(e) => setX(e.target.value)} className="...">
 *       <option value="">Select child</option>
 *       {children.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
 *   </Select>
 *
 * - Same props as <select>: value / defaultValue / onChange / name / required / disabled / id / className.
 * - A hidden native <select> keeps form submission (name), `required` validation,
 *   and `e.target.value` / `e.currentTarget.form` in onChange working unchanged.
 * - The search box appears when there are more than SEARCH_MIN options.
 * - The menu is positioned `fixed` in a portal so it isn't clipped inside modals.
 */

const SEARCH_MIN = 5;

type Opt = { value: string; label: string; disabled: boolean; group?: string };

type SelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "value" | "defaultValue" | "multiple"> & {
    value?: string | number;
    defaultValue?: string | number;
    /** Placeholder for the search box. */
    searchPlaceholder?: string;
};

function textOf(node: React.ReactNode): string {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
    return "";
}

function collectOptions(children: React.ReactNode, group?: string, out: Opt[] = []): Opt[] {
    React.Children.forEach(children, (child) => {
        if (!React.isValidElement(child)) return;
        const props = child.props as {
            value?: string | number;
            children?: React.ReactNode;
            disabled?: boolean;
            label?: string;
        };
        if (child.type === "option") {
            const label = textOf(props.children);
            out.push({
                value: props.value != null ? String(props.value) : label,
                label,
                disabled: !!props.disabled,
                group,
            });
        } else if (child.type === "optgroup") {
            collectOptions(props.children, props.label, out);
        } else if (child.type === React.Fragment) {
            collectOptions(props.children, group, out);
        }
    });
    return out;
}

export default function Select({
    value,
    defaultValue,
    onChange,
    name,
    required,
    disabled,
    id,
    className = "",
    children,
    searchPlaceholder = "Search...",
    form,
    "aria-label": ariaLabel,
}: SelectProps) {
    const options = useMemo(() => collectOptions(children), [children]);
    const controlled = value !== undefined;
    const [inner, setInner] = useState<string>(
        defaultValue != null ? String(defaultValue) : options.find((o) => !o.disabled)?.value ?? "",
    );
    const current = controlled ? String(value ?? "") : inner;
    // Native <select> shows the first option when the value matches nothing.
    const shown = options.find((o) => o.value === current) ?? options[0];

    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [active, setActive] = useState(0);
    const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number; up: boolean } | null>(
        null,
    );

    const nativeRef = useRef<HTMLSelectElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLUListElement>(null);
    const listId = useId();

    const searchable = options.length > SEARCH_MIN;
    const q = query.trim().toLowerCase();
    const filtered = q
        ? options.filter((o) => o.label.toLowerCase().includes(q) || (o.group ?? "").toLowerCase().includes(q))
        : options;

    const place = useCallback(() => {
        const btn = buttonRef.current;
        if (!btn) return;
        const r = btn.getBoundingClientRect();
        const below = window.innerHeight - r.bottom - 8;
        const above = r.top - 8;
        const up = below < 240 && above > below;
        setPos({
            top: up ? r.top - 4 : r.bottom + 4,
            left: r.left,
            width: Math.max(r.width, 200),
            maxHeight: Math.min(320, up ? above : below),
            up,
        });
    }, []);

    const openMenu = () => {
        if (disabled) return;
        place();
        setQuery("");
        setActive(Math.max(0, options.findIndex((o) => o.value === current)));
        setOpen(true);
    };

    const close = (focusButton = true) => {
        setOpen(false);
        if (focusButton) buttonRef.current?.focus();
    };

    const pick = (opt: Opt) => {
        if (opt.disabled) return;
        close();
        if (opt.value === current) return;
        if (!controlled) setInner(opt.value);
        const el = nativeRef.current;
        if (el) {
            // Update the DOM value first so handlers reading e.target / form see the new value.
            el.value = opt.value;
            onChange?.({
                target: el,
                currentTarget: el,
                type: "change",
                nativeEvent: new Event("change"),
                preventDefault() {},
                stopPropagation() {},
                isDefaultPrevented: () => false,
                isPropagationStopped: () => false,
                persist() {},
            } as unknown as React.ChangeEvent<HTMLSelectElement>);
        }
    };

    // Focus the search box (or list) when opening.
    useLayoutEffect(() => {
        if (!open) return;
        if (searchable) searchRef.current?.focus();
        else listRef.current?.focus();
    }, [open, searchable]);

    // Close on outside click; follow the trigger on scroll / resize.
    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (panelRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
            close(false);
        };
        const onScroll = (e: Event) => {
            if (panelRef.current?.contains(e.target as Node)) return;
            place();
        };
        document.addEventListener("mousedown", onDown);
        window.addEventListener("scroll", onScroll, true);
        window.addEventListener("resize", place);
        return () => {
            document.removeEventListener("mousedown", onDown);
            window.removeEventListener("scroll", onScroll, true);
            window.removeEventListener("resize", place);
        };
    }, [open, place]);

    // Keep the highlighted option in view.
    useEffect(() => {
        if (!open) return;
        listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
    }, [active, open]);

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(filtered.length - 1, i + 1));
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(0, i - 1));
        } else if (e.key === "Enter") {
            e.preventDefault();
            const opt = filtered[active];
            if (opt) pick(opt);
        } else if (e.key === "Escape" || e.key === "Tab") {
            if (e.key === "Escape") e.preventDefault();
            close(e.key === "Escape");
        }
    };

    const onButtonKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openMenu();
        }
    };

    let lastGroup: string | undefined;

    return (
        <>
            {/* Hidden native select: form value, `required` validation, and the onChange event target. */}
            <select
                ref={nativeRef}
                name={name}
                form={form}
                required={required}
                disabled={disabled}
                value={current}
                onChange={() => {}}
                tabIndex={-1}
                aria-hidden="true"
                className="sr-only"
                onFocus={() => buttonRef.current?.focus()}
            >
                {children}
            </select>

            <button
                ref={buttonRef}
                id={id}
                type="button"
                disabled={disabled}
                onClick={() => (open ? close() : openMenu())}
                onKeyDown={onButtonKeyDown}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                aria-label={ariaLabel}
                className={`${className} text-left disabled:cursor-not-allowed disabled:opacity-60`}
            >
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                    <span className="truncate">{shown?.label ?? " "}</span>
                    <ChevronDown
                        className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${open ? "rotate-180" : ""}`}
                        aria-hidden="true"
                    />
                </span>
            </button>

            {open && pos
                ? createPortal(
                      <div
                          ref={panelRef}
                          onKeyDown={onKeyDown}
                          style={{
                              position: "fixed",
                              left: pos.left,
                              width: pos.width,
                              maxHeight: pos.maxHeight,
                              ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
                          }}
                          className="z-[1000] flex flex-col overflow-hidden rounded-xl border border-gray-100 bg-white text-sm shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                      >
                          {searchable ? (
                              <div className="border-b border-gray-100 p-2 dark:border-neutral-800">
                                  <div className="relative">
                                      <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                                      <input
                                          ref={searchRef}
                                          type="text"
                                          value={query}
                                          onChange={(e) => {
                                              setQuery(e.target.value);
                                              setActive(0);
                                          }}
                                          placeholder={searchPlaceholder}
                                          className="w-full rounded-lg bg-gray-50 py-2 pl-8 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:bg-neutral-800 dark:text-gray-100"
                                      />
                                  </div>
                              </div>
                          ) : null}

                          <ul
                              ref={listRef}
                              id={listId}
                              role="listbox"
                              tabIndex={-1}
                              className="flex-1 overflow-y-auto p-1 outline-none"
                          >
                              {filtered.length === 0 ? (
                                  <li className="px-3 py-4 text-center text-xs text-gray-400">No results found</li>
                              ) : (
                                  filtered.map((opt, i) => {
                                      const header = opt.group && opt.group !== lastGroup ? opt.group : null;
                                      lastGroup = opt.group;
                                      const isSel = opt.value === current;
                                      return (
                                          <React.Fragment key={`${opt.group ?? ""}|${opt.value}|${i}`}>
                                              {header ? (
                                                  <li className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                                                      {header}
                                                  </li>
                                              ) : null}
                                              <li
                                                  role="option"
                                                  aria-selected={isSel}
                                                  aria-disabled={opt.disabled}
                                                  data-index={i}
                                                  onMouseEnter={() => setActive(i)}
                                                  onMouseDown={(e) => e.preventDefault()}
                                                  onClick={() => pick(opt)}
                                                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 ${
                                                      opt.disabled
                                                          ? "cursor-not-allowed text-gray-300 dark:text-neutral-600"
                                                          : isSel
                                                            ? "bg-blue-50 font-medium text-blue-600 dark:bg-blue-900/20 dark:text-blue-400"
                                                            : i === active
                                                              ? "bg-gray-100 text-gray-900 dark:bg-neutral-800 dark:text-gray-100"
                                                              : "text-gray-700 dark:text-gray-300"
                                                  }`}
                                              >
                                                  <span className="truncate">{opt.label}</span>
                                                  {isSel ? <Check className="h-4 w-4 shrink-0" /> : null}
                                              </li>
                                          </React.Fragment>
                                      );
                                  })
                              )}
                          </ul>
                      </div>,
                      document.body,
                  )
                : null}
        </>
    );
}
